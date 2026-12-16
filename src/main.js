import './style.css';
import { ANDROID, ANDROID_DOWNLOAD, APP_VERSION, DESKTOP, WINDOWS_DOWNLOAD, WINDOWS_PORTABLE } from './env.js';
import { categoryIcon, lockIcon, toolIcon, uiIcon } from './icons.js';
import { reloadForUpdate, rememberTool, startSession } from './lib/session.js';
import { addRecent, favorites, recents, saveTheme, toggleFavorite } from './store.js';
import { tools, categories } from './tools/index.js';
import { renderTool } from './tool-page.js';
import { h } from './ui.js';

const app = document.getElementById('app');
let cleanup = null;

const normalize = (s) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

const tile = (icon) => h('span', { class: 'tile' }, icon);
const categoryName = Object.fromEntries(categories.map((c) => [c.id, c.name]));

function card(tool) {
  const blocked = tool.blocked?.();
  return {
    haystack: normalize(`${tool.name} ${tool.desc} ${categoryName[tool.cat]}`),
    el: h(
      'a',
      { class: blocked ? 'card blocked' : 'card', href: `#/${tool.id}`, 'data-cat': tool.cat },
      tile(blocked ? lockIcon() : toolIcon(tool)),
      h('span', { class: 'card-text' }, h('strong', {}, tool.name), h('span', {}, blocked ? (tool.desktopOnly ? (tool.alsoAndroid ? 'Solo en las apps para Windows y Android.' : 'Solo en la versión para Windows.') : 'No disponible en este dispositivo.') : tool.desc)),
    ),
  };
}

function section({ id, name, icon, list, cat }) {
  const cards = list.map(card);
  return {
    cards,
    el: h(
      'section',
      { id, 'data-cat': cat },
      h('h2', {}, tile(icon), name, h('span', { class: 'count' }, String(cards.length))),
      h('div', { class: 'grid' }, cards.map((c) => c.el)),
    ),
  };
}

const byIds = (ids) => ids.map((id) => tools.find((t) => t.id === id)).filter(Boolean);

function home() {
  document.title = 'TodoEnUno · Herramientas en tu navegador';
  const sections = [
    { id: 'favoritas', name: 'Favoritas', icon: uiIcon('star'), list: byIds(favorites()) },
    { id: 'recientes', name: 'Usadas recientemente', icon: uiIcon('history'), list: byIds(recents()) },
    ...categories.map((category) => ({
      id: `cat-${category.id}`,
      name: category.name,
      icon: categoryIcon(category.id),
      list: tools.filter((t) => t.cat === category.id),
      cat: category.id,
    })),
  ]
    .filter((s) => s.list.length)
    .map(section);
  const empty = h('p', { class: 'muted', hidden: true }, 'Ninguna herramienta coincide con la búsqueda.');
  const search = h('input', {
    type: 'search',
    class: 'search',
    placeholder: `Buscar entre ${tools.length} herramientas…`,
    'aria-label': 'Buscar herramienta',
    oninput() {
      const query = normalize(search.value.trim());
      let total = 0;
      for (const s of sections) {
        let visible = 0;
        for (const c of s.cards) {
          const match = c.haystack.includes(query);
          c.el.hidden = !match;
          if (match) visible++;
        }
        s.el.hidden = visible === 0;
        total += visible;
      }
      empty.hidden = total > 0;
    },
  });
  const chips = h(
    'nav',
    { class: 'chips', 'aria-label': 'Categorías' },
    categories.map((category) =>
      h(
        'button',
        {
          type: 'button',
          class: 'chip',
          'data-cat': category.id,
          // Not a link: the URL hash belongs to the router.
          onclick: () => document.getElementById(`cat-${category.id}`).scrollIntoView(),
        },
        categoryIcon(category.id),
        category.name,
      ),
    ),
  );
  app.append(
    h(
      'div',
      { class: 'hero' },
      h(
        'div',
        { class: 'hero-head' },
        h(
          'div',
          { class: 'hero-copy' },
          h('h1', {}, 'Todas tus herramientas, ', h('em', {}, 'en un solo lugar')),
          h('p', {}, 'Imágenes, PDF, video, audio y texto. Gratis y privado: los archivos no salen de tu equipo.'),
        ),
        !DESKTOP && !ANDROID && WINDOWS_DOWNLOAD && windowsDownload(),
      ),
      search,
      chips,
    ),
    ...sections.map((s) => s.el),
    empty,
  );
}

/** "Descargar para Android": the release page until the APK's own address is known. */
function androidLink() {
  const link = h('a', { class: 'btn primary', href: ANDROID_DOWNLOAD }, 'Descargar para Android');
  latestRelease().then((latest) => latest && (link.href = latest.apk));
  return link;
}

const windowsDownload = () =>
  h(
    'div',
    { class: 'get-app' },
    h(
      'div',
      { class: 'get-app-btns' },
      h('a', { class: 'btn primary', href: WINDOWS_DOWNLOAD }, 'Descargar para Windows'),
      ANDROID_DOWNLOAD && androidLink(),
    ),
    WINDOWS_PORTABLE && h('a', { class: 'portable', href: WINDOWS_PORTABLE }, 'o Windows portable, sin instalar'),
  );

function favoriteButton(tool) {
  const button = h('button', {
    type: 'button',
    class: 'fav',
    'aria-label': 'Favorita',
    title: 'Marcar como favorita',
    'aria-pressed': String(favorites().includes(tool.id)),
    onclick: () => button.setAttribute('aria-pressed', String(toggleFavorite(tool.id))),
  });
  button.append(uiIcon('star'));
  return button;
}

function route() {
  cleanup?.();
  cleanup = null;
  app.replaceChildren();
  const id = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  const tool = tools.find((t) => t.id === id);
  rememberTool(tool?.id);
  if (!tool) return home();

  document.title = `${tool.name} · TodoEnUno`;
  const body = h('div', { class: 'tool' });
  app.append(
    h(
      'article',
      { class: 'tool-page', 'data-cat': tool.cat },
      h('a', { class: 'back', href: '#/' }, '← Todas las herramientas'),
      h(
        'header',
        { class: 'tool-head' },
        tile(toolIcon(tool)),
        h('div', { class: 'tool-title' }, h('h1', {}, tool.name), h('p', { class: 'desc' }, tool.desc)),
        favoriteButton(tool),
      ),
      h('div', { class: 'panel' }, body),
    ),
  );
  const blocked = tool.blocked?.();
  if (blocked) {
    body.append(h('p', { class: 'status error' }, blocked));
    if (tool.desktopOnly && !ANDROID && WINDOWS_DOWNLOAD) body.append(windowsDownload());
  }
  else {
    addRecent(tool.id);
    cleanup = renderTool(tool, body) || null;
  }
  window.scrollTo(0, 0);
}

function themeToggle() {
  const button = document.getElementById('theme');
  const root = document.documentElement;
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
  const bar = document.querySelector('meta[name="theme-color"]');
  // The browser's bar on phones takes the header's colour (--surface in style.css).
  const paint = () => {
    button.replaceChildren(uiIcon(isDark() ? 'sun' : 'moon'));
    bar.content = isDark() ? '#1a1a18' : '#ffffff';
  };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
  button.addEventListener('click', () => {
    root.dataset.theme = isDark() ? 'light' : 'dark';
    saveTheme(root.dataset.theme);
    paint();
  });
  paint();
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

let release = null;
/**
 * The latest release: its tag and the address of its APK, whose name carries the version
 * (TodoEnUno-1.2.3.apk). Null offline or with GitHub unavailable.
 */
function latestRelease() {
  release ||= fetch('https://api.github.com/repos/Tupyton/todoenuno/releases/latest')
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (!data?.tag_name) return null;
      const apks = (data.assets || []).filter((a) => a.name.endsWith('.apk'));
      // The versioned name first; TodoEnUno.apk only stays for apps up to 0.6.0.
      const apk = apks.find((a) => a.name !== 'TodoEnUno.apk') || apks[0];
      return { tag: data.tag_name, apk: apk?.browser_download_url || ANDROID_DOWNLOAD };
    })
    .catch(() => null);
  return release;
}

/**
 * Android app: a bar at the top when a newer version is published on GitHub (the Windows app does
 * the same with a dialog, see electron/main.js). Offline or with GitHub unavailable it says nothing.
 */
async function checkForUpdate() {
  try {
    const latest = await latestRelease();
    if (!latest || !isNewer(latest.tag, APP_VERSION)) return;
    const bar = h(
      'div',
      { class: 'update-bar', role: 'status' },
      h('span', {}, `Hay una nueva versión (${latest.tag.replace(/^v/, '')}).`),
      h('a', { class: 'btn primary', href: latest.apk, target: '_blank', rel: 'noopener' }, 'Descargar'),
      h('button', { type: 'button', class: 'icon', title: 'Cerrar', 'aria-label': 'Cerrar', onclick: () => bar.remove() }, '✕'),
    );
    document.body.prepend(bar);
  } catch {
    // Try again on the next start.
  }
}

/**
 * Android app: a link shared from another app (TikTok, YouTube…) opens the downloader with the link
 * filled in. Shared text often surrounds the link with a description, so only the first URL is kept.
 */
async function receiveShares() {
  const { registerPlugin } = await import('@capacitor/core');
  registerPlugin('ShareTarget').addListener('shared', ({ text }) => {
    const url = text?.match(/https?:\/\/\S+/)?.[0];
    if (!url) return;
    tools.find((t) => t.id === 'descargar').fields.find((f) => f.key === 'url').value = url;
    if (location.hash === '#/descargar') route();
    else location.hash = '#/descargar';
  });
}

// A page opened before a new version was published asks for parts the site no longer has: it reloads
// onto the new version (see reloadForUpdate). Vite reports its own imports with this event.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForUpdate(event.payload)) event.preventDefault();
});
window.addEventListener('unhandledrejection', (event) => reloadForUpdate(event.reason));

/** After that reload, a short note so the user knows why the page changed and repeats the last step. */
function updatedNotice() {
  try {
    if (sessionStorage.getItem('updated') !== '1') return;
    sessionStorage.removeItem('updated');
  } catch {
    return;
  }
  const bar = h(
    'div',
    { class: 'update-bar', role: 'status' },
    h('span', {}, 'TodoEnUno se actualizó a la versión nueva. Repite el último paso.'),
    h('button', { type: 'button', class: 'icon', title: 'Cerrar', 'aria-label': 'Cerrar', onclick: () => bar.remove() }, '✕'),
  );
  document.body.prepend(bar);
}

themeToggle();
updatedNotice();
window.addEventListener('hashchange', route);
// After Android closed the app in the background, it reopens in the tool the user was in.
startSession().then((id) => {
  if (id && !location.hash.replace(/^#\/?/, '')) history.replaceState(null, '', `#/${encodeURIComponent(id)}`);
  route();
});
if (ANDROID) {
  checkForUpdate();
  receiveShares();
}

// Installable and usable offline. Only in the built site: a worker would cache stale modules during development.
// Not in the desktop app, where the files are already on the computer.
if (import.meta.env.PROD && !DESKTOP && !ANDROID && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');
