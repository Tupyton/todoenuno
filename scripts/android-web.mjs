// Prepares the site for the Android app in www/: the same files as dist/, without the service worker,
// which the app has no use for. It also carries the FFmpeg wasm and ONNX Runtime, see below.
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('www', { recursive: true, force: true });
cpSync('dist', 'www', { recursive: true, filter: (path) => !/(^|[\\/])sw\.js$/.test(path) });
// The website downloads the FFmpeg wasm from a CDN (src/lib/ffmpeg.js); the app carries it, so video
// and audio tools work without a connection.
copyFileSync('node_modules/@ffmpeg/core/dist/esm/ffmpeg-core.wasm', 'www/ffmpeg/ffmpeg-core.wasm');
// ONNX Runtime for "Quitar fondo" travels inside the APK (about 4 MB compressed); the Windows app
// downloads it instead, and the website loads it from a CDN.
mkdirSync('www/components/ort', { recursive: true });
for (const file of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  copyFileSync(`node_modules/onnxruntime-web/dist/${file}`, `www/components/ort/${file}`);
}
console.log('Listo: www');
