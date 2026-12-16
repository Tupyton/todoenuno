// Desktop app: serves the built site from this computer and adds what a browser tab cannot do
// by itself (downloading with yt-dlp, choosing a screen to record, native FFmpeg and Windows voices).
import { app, BrowserWindow, desktopCapturer, dialog, Menu, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { createDownloader } from '../server/downloader.js';
import { createComponents } from './components.js';
import { createComponentTools, createFFmpegHandler, handleSpeech } from './native.js';

// A fixed port keeps the page's address the same on every start, and with it the saved
// favourites, recent tools and theme. If something else has it, any free port will do for this run.
const PORT = 47823;
const DIST = join(app.getAppPath(), 'dist');
const RELEASES = 'https://github.com/Tupyton/todoenuno/releases';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

/**
 * FFmpeg comes with the Windows build (resources/bin), so video and audio work without a connection;
 * elsewhere, and when running from source, the system's is used. yt-dlp is a component (components.js),
 * downloaded the first time something is downloaded, which needs a connection anyway. Returns `ffmpeg()`,
 * which gives the command to run, and the downloader's request handler.
 */
function programs(components) {
  const bundled = join(process.resourcesPath, 'bin');
  const bin = app.isPackaged && existsSync(join(bundled, 'ffmpeg.exe')) ? bundled : null;
  const ffmpeg = () => (bin ? join(bin, 'ffmpeg.exe') : 'ffmpeg');
  // yt-dlp goes stale quickly: it updates itself in place, once per start, before its first download.
  let updated = null;
  /** POST /api/download and /api/download/info (see server/downloader.js). */
  async function download(req, res, url) {
    let options;
    try {
      await components.install('yt-dlp');
      const ytDlp = components.program('yt-dlp');
      const own = ytDlp !== 'yt-dlp'; // not the system's, which its package manager updates
      // Best effort: without a connection the current version keeps working.
      if (own) updated ??= new Promise((resolve) => spawn(ytDlp, ['-U'], { stdio: 'ignore', windowsHide: true }).on('error', resolve).on('close', resolve));
      await updated;
      options = { ytDlp, ffmpegLocation: bin ?? undefined };
    } catch (error) {
      return res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `No se pudo preparar el descargador: ${error.message}` }));
    }
    const handlers = createDownloader(options);
    return url.pathname === '/api/download/info' ? handlers.info(req, res) : handlers.download(req, res);
  }
  // Earlier versions kept a copy of yt-dlp here.
  rm(join(app.getPath('userData'), 'yt-dlp.exe'), { force: true }).catch(() => {});
  return { ffmpeg, download };
}

function sendFile(url, res) {
  const path = normalize(join(DIST, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
  if (!path.startsWith(DIST + sep) || !existsSync(path)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  createReadStream(path)
    .on('error', () => res.destroy())
    .pipe(res);
}

/*
 * Screen recording: Electron has no picker of its own, so the page lists the screens and windows,
 * the user picks one there, and the next capture request gets that one.
 */
let chosenSource = null;

async function listSources(res) {
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
    const list = sources.map(({ id, name, thumbnail }) => ({ id, name, thumbnail: thumbnail.toDataURL() }));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(list));
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`No se pudieron leer las pantallas: ${error.message}`);
  }
}

function chooseSource(res, url) {
  chosenSource = url.searchParams.get('id');
  res.writeHead(204).end();
}

function startServer({ download, ffmpeg, components, componentTools }) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const { port } = server.address();
      const origin = `http://127.0.0.1:${port}`;
      // Only this app's own page: a website open in the user's browser must not reach this server.
      if (req.headers.host !== `127.0.0.1:${port}`) return res.writeHead(403).end();
      const url = new URL(req.url, origin);
      if (url.pathname.startsWith('/api/')) {
        if (req.headers.origin !== origin) return res.writeHead(403).end();
        if (req.method !== 'POST') return res.writeHead(405).end();
        if (url.pathname === '/api/download' || url.pathname === '/api/download/info') return download(req, res, url);
        if (url.pathname === '/api/ffmpeg' || url.pathname.startsWith('/api/ffmpeg/')) return ffmpeg(req, res, url);
        if (url.pathname === '/api/tts' || url.pathname === '/api/voices') return handleSpeech(req, res, url);
        if (url.pathname.startsWith('/api/components/')) return components.handle(req, res, url);
        if (['/api/transcribe', '/api/upscale', '/api/pdf-compress', '/api/progress'].includes(url.pathname)) return componentTools(req, res, url);
        if (url.pathname === '/api/sources') return listSources(res);
        if (url.pathname === '/api/sources/choose') return chooseSource(res, url);
        return res.writeHead(404).end();
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
      if (url.pathname.startsWith('/components/')) return components.serve(url, res);
      sendFile(url, res);
    });
    server.once('error', (error) => {
      if (error.code !== 'EADDRINUSE') return reject(error);
      server.once('error', reject).listen(0, '127.0.0.1');
    });
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
    server.listen(PORT, '127.0.0.1');
  });
}

/** True when version `a` ("1.2.3", with or without a leading "v") is newer than `b`. */
function isNewer(a, b) {
  const parts = (v) => v.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

/**
 * Tells the user when a newer version is published on GitHub and offers the same kind of file
 * they are running (the portable .exe or the installer). Best effort: offline, it says nothing.
 */
async function checkForUpdate(window) {
  if (!app.isPackaged) return;
  try {
    const response = await fetch('https://api.github.com/repos/Tupyton/todoenuno/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) return;
    const { tag_name: latest } = await response.json();
    if (!latest || !isNewer(latest, app.getVersion())) return;
    // The portable's launcher (desktop/portable.nsi) sets this variable; the installed app does not have it.
    const file = process.env.PORTABLE_EXECUTABLE_FILE ? 'TodoEnUno-Portable.exe' : 'TodoEnUno-Instalador.msi';
    const { response: choice } = await dialog.showMessageBox(window, {
      type: 'info',
      title: 'Nueva versión disponible',
      message: `Hay una nueva versión de TodoEnUno (${latest.replace(/^v/, '')}).`,
      detail: `Tienes la ${app.getVersion()}. ¿Quieres descargarla ahora?`,
      buttons: ['Descargar', 'Más tarde'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) shell.openExternal(`${RELEASES}/latest/download/${file}`);
  } catch {
    // No connection or GitHub unavailable: try again on the next start.
  }
}

function openWindow(origin) {
  const window = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 360,
    minHeight: 480,
    backgroundColor: '#121211',
    title: 'TodoEnUno',
    icon: join(DIST, 'icon-512.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const external = (url) => {
    if (/^https?:\/\//.test(url) && !url.startsWith(origin)) shell.openExternal(url);
  };
  // Links to other sites open in the user's browser; this window only ever shows the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(origin)) return;
    event.preventDefault();
    external(url);
  });
  window.loadURL(origin);
  window.webContents.once('did-finish-load', () => checkForUpdate(window));
}

// A second start focuses the window that is already open: two copies would fight over the port.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // The screen or window chosen in the page (see listSources), or the main screen. On Windows the
    // computer's sound is recorded too.
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen', 'window'] })
        .then((sources) => {
          const source = sources.find((s) => s.id === chosenSource) || sources.find((s) => s.id.startsWith('screen:'));
          chosenSource = null;
          callback(source ? { video: source, ...(process.platform === 'win32' && { audio: 'loopback' }) } : {});
        })
        .catch(() => callback({}));
    });
    const components = createComponents(join(app.getPath('userData'), 'componentes'));
    const { ffmpeg, download } = programs(components);
    openWindow(
      await startServer({
        download,
        ffmpeg: createFFmpegHandler(ffmpeg),
        components,
        componentTools: createComponentTools(components, ffmpeg),
      }),
    );
  });
}
