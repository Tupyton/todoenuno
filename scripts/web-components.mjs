// Adds to the built website (dist/) what "Quitar fondo" needs to run in the browser: ONNX Runtime and
// the silueta model. The Windows app downloads both as components and the Android app has its own copy,
// so this runs only for the website (netlify.toml), after `vite build`. The model is downloaded once
// and kept in node_modules/.cache, which Netlify keeps between builds.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const OUT = process.argv[2] || 'dist';
const MODEL = {
  url: 'https://github.com/Tupyton/todoenuno/releases/download/componentes/silueta.onnx',
  sha256: '75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb',
};
const CACHE = 'node_modules/.cache/todoenuno/silueta.onnx';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

mkdirSync(`${OUT}/components/ort`, { recursive: true });
for (const file of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  copyFileSync(`node_modules/onnxruntime-web/dist/${file}`, `${OUT}/components/ort/${file}`);
}

if (!existsSync(CACHE) || sha256(readFileSync(CACHE)) !== MODEL.sha256) {
  console.log('Descargando el modelo para quitar el fondo (44 MB)…');
  const response = await fetch(MODEL.url);
  if (!response.ok) throw new Error(`No se pudo descargar el modelo: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== MODEL.sha256) throw new Error('El modelo descargado no es el esperado (sha256 distinto).');
  mkdirSync('node_modules/.cache/todoenuno', { recursive: true });
  writeFileSync(CACHE, bytes);
}
copyFileSync(CACHE, `${OUT}/components/silueta.onnx`);
console.log(`Listo: ${OUT}/components`);
