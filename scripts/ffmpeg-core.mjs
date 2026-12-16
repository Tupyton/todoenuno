// Copies the FFmpeg core's JavaScript into public/ffmpeg so the site serves it itself. Its 32 MB wasm is
// not part of the site: the website downloads it from jsDelivr the first time a tool needs it (see
// src/lib/ffmpeg.js), the Android app carries it (scripts/android-web.mjs) and the Windows app uses its
// own FFmpeg.
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

const src = 'node_modules/@ffmpeg/core/dist/esm';
const out = 'public/ffmpeg';
mkdirSync(out, { recursive: true });
copyFileSync(`${src}/ffmpeg-core.js`, `${out}/ffmpeg-core.js`);
// Left by earlier versions of this script, which served the wasm from the site.
rmSync(`${out}/ffmpeg-core.wasm`, { force: true });
