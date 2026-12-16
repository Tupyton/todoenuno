// Builds release/TodoEnUno-Portable.exe from the app electron-builder left unpacked in
// release/win-unpacked, with desktop/portable.nsi (see there why it is not electron-builder's portable).
// NSIS comes from electron-builder, which downloads it and checks it the same way it does for itself.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getMakeNsisPath } from 'app-builder-lib/out/toolsets/windows.js';

const APP_DIR = resolve('release/win-unpacked');
if (!existsSync(resolve(APP_DIR, 'TodoEnUno.exe'))) {
  console.error(`Falta ${APP_DIR}\\TodoEnUno.exe: compila antes con electron-builder --win.`);
  process.exit(1);
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const makensis = await getMakeNsisPath();
const defines = {
  APP_DIR,
  VERSION: version,
  OUT_FILE: resolve('release/TodoEnUno-Portable.exe'),
  SPLASH: resolve('desktop/splash.bmp'),
  ICON: resolve('desktop/icon.ico'),
};
const args = ['-INPUTCHARSET', 'UTF8', ...Object.entries(defines).map(([k, v]) => `-D${k}=${v}`), resolve('desktop/portable.nsi')];
const { status } = spawnSync(makensis.path, args, { stdio: 'inherit', env: { ...process.env, ...makensis.env } });
process.exit(status ?? 1);
