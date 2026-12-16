import { execFFmpeg } from '../lib/ffmpeg.js';
import { base, ext } from '../ui.js';
import { FFMPEG_NOTE, audioCodec, audioFormat, bitrate, ffmpegTool } from './media.js';

const EVEN = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';

/* Picture and audio to video */

function pictureVideo({ files, v, progress }) {
  const picture = files.find((f) => f.type.startsWith('image/'));
  const audio = files.find((f) => f.type.startsWith('audio/') || f.type.startsWith('video/'));
  if (!picture || !audio || files.length !== 2) throw new Error('Elige una imagen y un audio.');
  const inputs = [
    { name: `imagen.${ext(picture.name) || 'png'}`, data: picture },
    { name: `audio.${ext(audio.name) || 'mp3'}`, data: audio },
  ];
  const [w, ht] = v.size.split('x');
  const frame =
    v.size === 'original'
      ? EVEN
      : `scale=${w}:${ht}:force_original_aspect_ratio=decrease,pad=${w}:${ht}:(ow-iw)/2:(oh-ih)/2:color=${v.color.replace('#', '0x')},setsar=1`;
  return execFFmpeg({
    inputs,
    args: [
      '-loop', '1', '-framerate', '24', '-i', inputs[0].name, '-i', inputs[1].name,
      '-map', '0:v', '-map', '1:a', '-vf', `${frame},format=yuv420p`,
      // A still picture: x264 repeats it at almost no cost.
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '28', '-r', '24',
      '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart',
    ],
    outExt: 'mp4',
    name: `${base(audio.name)}.mp4`,
    progress,
  });
}

export default [
  ffmpegTool({
    id: 'audio-normalizar',
    name: 'Normalizar volumen',
    desc: 'Iguala el volumen de grabaciones de voz, clases o podcasts al nivel estándar.',
    cat: 'audio',
    action: 'Normalizar',
    fields: [
      {
        key: 'target',
        label: 'Nivel',
        type: 'select',
        value: '-16',
        options: [
          ['-14', 'Fuerte (−14 LUFS, Spotify y YouTube)'],
          ['-16', 'Normal (−16 LUFS, podcasts y web)'],
          ['-19', 'Suave (−19 LUFS, voz)'],
          ['-23', 'Televisión (−23 LUFS)'],
        ],
      },
      { key: 'denoise', label: 'Quitar ruido de fondo (ventilador, soplido, zumbido)', type: 'checkbox', value: false },
      audioFormat,
      bitrate,
    ],
    build: (v) => ({
      // loudnorm works at 192 kHz; the result goes back to a normal rate.
      // Noise first (hiss, fan, hum below 80 Hz), then the level, so the noise is not raised with the voice.
      args: [
        '-vn',
        '-af',
        [v.denoise && 'highpass=f=80,afftdn=nf=-25', `loudnorm=I=${v.target}:TP=-1.5:LRA=11`].filter(Boolean).join(','),
        '-ar',
        '48000',
        ...audioCodec(v.format, v.kbps),
      ],
      outExt: v.format,
    }),
  }),
  ffmpegTool({
    id: 'audio-silencios',
    name: 'Quitar silencios',
    desc: 'Corta las pausas largas de una grabación de voz o de una clase.',
    cat: 'audio',
    action: 'Quitar silencios',
    fields: [
      { key: 'duration', label: 'Pausa mínima a quitar (segundos)', type: 'number', min: 0.1, max: 10, step: 0.1, value: 0.7 },
      { key: 'threshold', label: 'Qué cuenta como silencio (dB)', type: 'range', min: -70, max: -20, value: -45, hint: 'Más alto (hacia −20) corta también ruido de fondo; más bajo, solo silencio total.' },
      audioFormat,
      bitrate,
    ],
    build(v) {
      if (!(v.duration > 0)) throw new Error('Indica la pausa mínima en segundos.');
      // A tenth of a second of each pause stays, so words do not run into each other.
      const filter = `silenceremove=start_periods=1:start_threshold=${v.threshold}dB:stop_periods=-1:stop_duration=${v.duration}:stop_threshold=${v.threshold}dB:stop_silence=0.1`;
      return { args: ['-vn', '-af', filter, ...audioCodec(v.format, v.kbps)], outExt: v.format };
    },
  }),
  ffmpegTool({
    id: 'audio-onda',
    name: 'Forma de onda o espectrograma',
    desc: 'Dibuja el audio como imagen: su onda o su espectro de frecuencias.',
    cat: 'audio',
    action: 'Dibujar',
    fields: [
      {
        key: 'kind', group: 'Dibujo',
        label: 'Dibujo',
        type: 'select',
        value: 'wave',
        options: [
          ['wave', 'Forma de onda'],
          ['spectrum', 'Espectrograma'],
        ],
      },
      { key: 'width', group: 'Dibujo', label: 'Ancho (px)', type: 'number', min: 200, max: 4000, value: 1920 },
      { key: 'height', group: 'Dibujo', label: 'Alto (px)', type: 'number', min: 100, max: 2000, value: 480 },
      { key: 'color', group: 'Colores', label: 'Color de la onda', type: 'color', value: '#c24127', when: (v) => v.kind === 'wave' },
      { key: 'split', group: 'Dibujo', label: 'Un dibujo por canal (izquierdo y derecho)', type: 'checkbox', value: false, when: (v) => v.kind === 'wave' },
      {
        key: 'palette', group: 'Colores',
        label: 'Colores',
        type: 'select',
        value: 'intensity',
        options: [
          ['intensity', 'Azul a amarillo'],
          ['fire', 'Fuego'],
          ['viridis', 'Viridis'],
          ['magma', 'Magma'],
          ['rainbow', 'Arcoíris'],
          ['channel', 'Por canal'],
        ],
        when: (v) => v.kind === 'spectrum',
      },
      { key: 'transparent', group: 'Colores', label: 'Fondo transparente', type: 'checkbox', value: true, when: (v) => v.kind === 'wave' },
      { key: 'background', group: 'Colores', label: 'Color de fondo', type: 'color', value: '#ffffff', when: (v) => v.kind === 'wave' && !v.transparent },
    ],
    build(v) {
      const size = `${Math.round(v.width)}x${Math.round(v.height)}`;
      if (v.kind !== 'wave') {
        return { args: ['-filter_complex', `[0:a]showspectrumpic=s=${size}:legend=0:color=${v.palette || 'intensity'}`, '-frames:v', '1'], outExt: 'png' };
      }
      const wave = `showwavespic=s=${size}:colors=${v.color.replace('#', '0x')}${v.split ? ':split_channels=1' : ''}`;
      // The wave is drawn on transparency; a background is a colour layer under it.
      const filter = v.transparent === false ? `color=c=${(v.background || '#ffffff').replace('#', '0x')}:s=${size}[bg];[0:a]${wave}[w];[bg][w]overlay=format=auto` : `[0:a]${wave}`;
      return { args: ['-filter_complex', filter, '-frames:v', '1'], outExt: 'png' };
    },
  }),
  {
    id: 'video-desde-imagen',
    name: 'Imagen y audio a video',
    desc: 'Une una portada y una canción o grabación en un MP4 listo para YouTube o redes.',
    cat: 'video',
    action: 'Crear video',
    files: { accept: 'image/*,audio/*', multiple: true, preview: false },
    fields: [
      {
        key: 'size',
        label: 'Tamaño',
        type: 'select',
        value: '1280x720',
        options: [
          ['1280x720', 'Horizontal 1280 × 720 (YouTube)'],
          ['1920x1080', 'Horizontal 1920 × 1080'],
          ['1080x1080', 'Cuadrado 1080 × 1080'],
          ['1080x1920', 'Vertical 1080 × 1920 (historias, reels)'],
          ['original', 'Tamaño de la imagen'],
        ],
      },
      { key: 'color', label: 'Color de las franjas', type: 'color', value: '#000000', hint: 'Si la imagen no llena el cuadro.' },
    ],
    note: `Elige la imagen y el archivo de audio. El video dura lo mismo que el audio. ${FFMPEG_NOTE}`,
    run: pictureVideo,
  },
];
