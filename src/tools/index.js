import download from './download.js';
import image from './image.js';
import photoMetadata from './photo-metadata.js';
import pdf from './pdf.js';
import media from './media.js';
import text from './text.js';
import imageEditors from './image-editors.js';
import mediaCompose from './media-compose.js';
import pdfEditors from './pdf-editors.js';
import utilities from './utilities.js';
import office from './office.js';
import speech from './speech.js';
import fonts from './fonts.js';
import scanner from './scanner.js';
import extras from './extras.js';
import imageLayout from './image-layout.js';
import pdfLayout from './pdf-layout.js';
import mediaAudio from './media-audio.js';
import codes from './codes.js';
import ocr from './ocr.js';

export const categories = [
  { id: 'descargas', name: 'Descargas' },
  { id: 'imagen', name: 'Imagen' },
  { id: 'pdf', name: 'PDF' },
  { id: 'documentos', name: 'Documentos' },
  { id: 'video', name: 'Video' },
  { id: 'audio', name: 'Audio' },
  { id: 'texto', name: 'Texto' },
  { id: 'utilidades', name: 'Utilidades' },
];

export const tools = [
  ...download, ...image, ...photoMetadata, ...imageEditors, ...imageLayout, ...pdf, ...pdfEditors, ...pdfLayout, ...office, ...scanner,
  ...media, ...mediaCompose, ...mediaAudio, ...text, ...ocr, ...speech, ...utilities, ...codes, ...fonts, ...extras,
];
