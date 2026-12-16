# TodoEnUno

Más de 90 herramientas de imagen, PDF, documentos, video, audio y texto en una sola app. Todo se procesa en el dispositivo: los archivos no se suben a ningún servidor.

- Sitio: https://todoenunoapp.netlify.app
- Versión para Windows:
  - [TodoEnUno-Instalador.msi](https://github.com/Tupyton/todoenuno/releases/latest/download/TodoEnUno-Instalador.msi): instalador de Windows (MSI), con accesos directos y desinstalación desde Windows.
  - [TodoEnUno-Portable.exe](https://github.com/Tupyton/todoenuno/releases/latest/download/TodoEnUno-Portable.exe): se abre sin instalar. La primera vez que abres cada versión tarda un poco (la prepara en tu carpeta de usuario); después abre al instante.
- Versión para Android: `TodoEnUno-<versión>.apk` en la [última versión](https://github.com/Tupyton/todoenuno/releases/latest), para teléfonos de 64 bits. Funciona sin conexión, guarda los resultados en `Documentos/TodoEnUno`, descarga video y audio con yt-dlp (en `Descargas/TodoEnUno`), convierte texto en voz con las voces del teléfono y avisa cuando hay una versión nueva.

La versión para Windows añade lo que un navegador no puede hacer por sí solo:

- Descargador de video y audio (yt-dlp).
- FFmpeg nativo en todas las herramientas de video y audio, con la tarjeta gráfica cuando la hay y sin límite de tamaño.
- Grabar una pantalla o ventana concreta, con el sonido del equipo.
- Transcribir audio o video a texto o subtítulos (whisper.cpp), aumentar la resolución de imágenes (Real-ESRGAN) y comprimir PDF conservando el texto (Ghostscript).

FFmpeg viene en la app, así que video y audio funcionan sin conexión. yt-dlp y los demás programas y modelos no vienen en el instalador: la app descarga cada uno la primera vez que se usa, desde el release `componentes`, y comprueba su SHA-256.
- Aviso al abrirse cuando hay una versión nueva.

Quitar el fondo (ONNX Runtime) funciona en las tres versiones, en el propio dispositivo. El modelo se descarga la primera vez que se usa: en Windows y Android desde el release `componentes`, y en el sitio desde copias públicas en Hugging Face, comprobando su SHA-256 (ONNX Runtime llega desde jsDelivr).

En los navegadores basados en Chromium y en la app, las herramientas pueden procesar todos los archivos de una carpeta.

## Desarrollo

Requiere Node.js 20 o superior.

```bash
npm install
npm run dev
```

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Servidor de desarrollo |
| `npm run build` | Compila el sitio en `dist/` |
| `npm run downloader` | Servidor local de descargas para usar con el sitio en `localhost` (necesita `yt-dlp` y `ffmpeg`) |
| `npm run desktop` | Abre la app de escritorio desde el código |
| `npm run desktop:win` | Compila el instalador MSI y el `.exe` portable para Windows en `release/` |
| `npm run desktop:binaries` | Descarga el FFmpeg que lleva la app de Windows (con `-- --yt-dlp`, también yt-dlp para el release `componentes`) |
| `npm run android` | Prepara la app de Android en `android/` (luego `./gradlew assembleDebug` dentro de `android/`) |

## Estructura

- `src/` — la app web: cada herramienta se declara en `src/tools/`.
- `electron/` — proceso principal de la app de escritorio.
- `android/` — app de Android (Capacitor), con los plugins nativos de descargas y voz.
- `server/` — descargas con `yt-dlp`.
- `scripts/` — preparación de FFmpeg, libarchive, los componentes de Windows y el `.exe` portable.

## Tecnologías

JavaScript, Vite, FFmpeg (WebAssembly y nativo), pdf-lib, pdf.js, qpdf, SheetJS, libarchive, Electron, Capacitor, youtubedl-android, whisper.cpp, Real-ESRGAN, ONNX Runtime, Ghostscript.

## Autor

Javier Stiven Martínez Cáceres — https://javiermportfolio.netlify.app
