// Local downloads for TodoEnUno: runs yt-dlp on this machine and hands the file to the page.
// As a server for the site in a browser: `npm run downloader` (listens on 127.0.0.1 only).
// The desktop app (electron/main.js) uses createDownloader() on its own server instead.
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = 47821;
const MAX_BODY = 4096;

// Only these pages may use the server; any other website calling it is refused.
const ALLOWED_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'https://todoenunoapp.netlify.app',
  ...(process.env.TODOENUNO_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
]);

// The same choices as the Android app (DownloaderPlugin.java); anything else falls back to the first.
// The formats of the app's own converters (src/tools/media.js), plus the audio track as the site has it.
const AUDIO_FORMATS = ['mp3', 'm4a', 'wav', 'ogg', 'opus', 'flac', 'best'];
const LOSSY = new Set(['mp3', 'm4a', 'ogg', 'opus']);
const BITRATES = new Set(['320', '256', '192', '160', '128', '96', '64']); // kbps; anything else is the best VBR (0)
const VIDEO_FORMATS = ['mp4', 'webm', 'mkv', 'mov', 'avi'];

/**
 * yt-dlp's options for a video container: which streams to prefer so they fit it, what to merge into,
 * and how to end in it when the site has something else. MP4, MKV and MOV take the streams as they are
 * (remuxed); WebM wants VP9 and Opus and AVI older codecs, so those are converted when the site lacks them.
 */
function containerArgs(format, codec) {
  const h264 = ['-S', 'vcodec:h264,acodec:m4a'];
  const sort = format === 'webm' ? ['-S', 'vcodec:vp9,acodec:opus'] : format === 'mov' || format === 'avi' || codec === 'h264' ? h264 : [];
  const convert = format === 'webm' || format === 'avi' ? '--recode-video' : '--remux-video';
  return [...sort, '--merge-output-format', format === 'avi' ? 'mkv' : format, convert, format];
}

function ytDlpArgs({ kind, quality, audioQuality, audioFormat, videoFormat, videoCodec }, dir) {
  const common = ['--no-playlist', '--no-progress', '--no-warnings', '--restrict-filenames', '-o', join(dir, '%(title).100B.%(ext)s')];
  if (kind === 'audio') {
    const bitrate = LOSSY.has(audioFormat) ? ['--audio-quality', BITRATES.has(audioQuality) ? `${audioQuality}K` : '0'] : [];
    // yt-dlp calls Vorbis in an OGG file "vorbis".
    return [...common, '-x', '--audio-format', audioFormat === 'ogg' ? 'vorbis' : audioFormat, ...bitrate];
  }
  // Any height the video has (the page lists them, see src/tools/download.js); empty is the best.
  const limit = /^\d{2,4}$/.test(quality) ? `[height<=${quality}]` : '';
  // Without a preference yt-dlp takes the best streams (often AV1 or VP9 with Opus); H.264 with AAC plays everywhere.
  return [...common, '-f', `bv*${limit}+ba/b${limit}/b`, ...containerArgs(videoFormat, videoCodec)];
}

const oneOf = (value, list) => (list.includes(value) ? value : list[0]);

/** Runs yt-dlp; resolves with what it printed (only kept when `keepOutput`, for -J). */
function run(command, args, keepOutput = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', keepOutput ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
    const out = [];
    if (keepOutput) child.stdout.on('data', (chunk) => out.push(chunk));
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-4000)));
    child.on('error', (error) => reject(new Error(error.code === 'ENOENT' ? 'yt-dlp no está instalado en este equipo.' : error.message)));
    child.on('close', (code) => {
      if (code === 0) return resolve(Buffer.concat(out).toString('utf8'));
      const lines = stderr.trim().split('\n');
      reject(new Error(lines.findLast((line) => line.startsWith('ERROR')) || lines.at(-1) || `yt-dlp terminó con código ${code}`));
    });
  });
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) throw new Error('Petición demasiado grande.');
  }
  return JSON.parse(body);
}

function parseRequest(data) {
  let url;
  try {
    url = new URL(String(data.url));
  } catch {
    throw new Error('La URL no es válida.');
  }
  // http(s) only: keeps yt-dlp away from local files and other schemes.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Solo se admiten URL http o https.');
  return {
    url: url.href,
    kind: data.kind === 'audio' ? 'audio' : 'video',
    quality: String(data.quality || ''),
    audioQuality: String(data.audioQuality || ''),
    audioFormat: oneOf(data.audioFormat, AUDIO_FORMATS),
    videoFormat: oneOf(data.videoFormat, VIDEO_FORMATS),
    videoCodec: data.videoCodec === 'h264' ? 'h264' : '',
  };
}

/**
 * Returns the handlers for POST /download and POST /download/info. `ytDlp` is the program to run;
 * `ffmpegLocation` is the folder with ffmpeg and ffprobe when they are not on the PATH (the desktop
 * app ships its own).
 */
export function createDownloader({ ytDlp = 'yt-dlp', ffmpegLocation } = {}) {
  const extra = ffmpegLocation ? ['--ffmpeg-location', ffmpegLocation] : [];

  /** What yt-dlp knows of the video without downloading it (-J): title, picture, formats… */
  async function info(req, res) {
    try {
      const { url } = parseRequest(await readJson(req));
      const json = await run(ytDlp, ['-J', '--no-playlist', '--no-warnings', '--', url], true);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(json);
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message }));
    }
  }

  async function download(req, res) {
    let dir;
    try {
      const request = parseRequest(await readJson(req));
      dir = await mkdtemp(join(tmpdir(), 'todoenuno-'));
      // `--` ends the options, so the URL can never be read as a yt-dlp flag.
      await run(ytDlp, [...ytDlpArgs(request, dir), ...extra, '--', request.url]);
      const [name] = await readdir(dir);
      if (!name) throw new Error('yt-dlp no produjo ningún archivo.');
      const path = join(dir, name);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': (await stat(path)).size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
      await new Promise((resolve, reject) => createReadStream(path).on('error', reject).on('close', resolve).pipe(res));
    } catch (error) {
      if (res.headersSent) res.destroy();
      else res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message }));
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  return { download, info };
}

function serve() {
  const { download, info } = createDownloader();
  createServer((req, res) => {
    const origin = req.headers.origin;
    if (!ALLOWED_ORIGINS.has(origin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Origen no permitido.' }));
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    // Chrome asks this before letting a public page reach a local address.
    res.setHeader('Access-Control-Allow-Private-Network', 'true');

    if (req.method === 'OPTIONS') res.writeHead(204).end();
    else if (req.method === 'GET' && req.url === '/health') res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    else if (req.method === 'POST' && req.url === '/download') download(req, res);
    else if (req.method === 'POST' && req.url === '/download/info') info(req, res);
    else res.writeHead(404).end();
  }).listen(PORT, '127.0.0.1', () => console.log(`Servidor de descargas en http://127.0.0.1:${PORT}`));
}

// Only when run as a program, not when the desktop app imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve();
