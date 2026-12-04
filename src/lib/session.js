// Picking up where the user left off. Android closes apps in the background to free memory, and the
// app then starts again from scratch: the open tool and the photos taken in the scanner were lost.
// The open tool is remembered in localStorage and the scanner's work in IndexedDB (photos are too big
// for localStorage). Both are only brought back when the app is reopened after being closed that way
// (or, on the website, when the same tab reloads); a normal start clears them, so ID photos do not linger.
import { ANDROID } from '../env.js';

const LAST_TOOL = 'last-tool';
const DRAFT_MARK = 'draft'; // sessionStorage, website only: this tab has a draft
const DB = 'todoenuno';
const STORE = 'draft';

let restoring = false;

/** A short unique id for a saved file. */
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

async function wasRestored() {
  if (!ANDROID) {
    try {
      return sessionStorage.getItem(DRAFT_MARK) === '1';
    } catch {
      return false;
    }
  }
  try {
    const { registerPlugin } = await import('@capacitor/core');
    return (await registerPlugin('AppState').wasRestored()).restored === true;
  } catch {
    return false;
  }
}

/**
 * Called once at startup. Returns the tool to reopen (Android only, where the page starts without its
 * address), or null. Clears what was saved when the app was not restored.
 */
export async function startSession() {
  restoring = await wasRestored();
  if (!restoring) {
    await clearDraft();
    if (ANDROID) forgetTool();
    return null;
  }
  if (!ANDROID) return null;
  try {
    return localStorage.getItem(LAST_TOOL);
  } catch {
    return null;
  }
}

/** Remembers the open tool (null on the home screen). Android only: browsers keep it in the address. */
export function rememberTool(id) {
  if (!ANDROID) return;
  try {
    if (id) localStorage.setItem(LAST_TOOL, id);
    else localStorage.removeItem(LAST_TOOL);
  } catch {
    // The tool is just not reopened.
  }
}

const forgetTool = () => rememberTool(null);

let opening = null;
function db() {
  opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

/** Runs `fn(store)` in a transaction and resolves with the last request's result. Never rejects. */
async function tx(mode, fn) {
  try {
    const store = (await db()).transaction(STORE, mode).objectStore(STORE);
    return await new Promise((resolve, reject) => {
      const request = fn(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch {
    // Without storage (private mode, full disk) the work is simply not kept.
    return undefined;
  }
}

/**
 * A tool's saved work: a small record (`save`/`load`) plus its files kept apart under their own ids
 * (`putFile`/`getFile`/`deleteFile`), so a small change does not rewrite every photo.
 */
export function draft(name) {
  // A separator below every printable character, so clearing "pdf" leaves "pdf-dividir" alone.
  const key = (id) => `${name}\u0000${id}`;
  const mark = () => {
    if (ANDROID) return;
    try {
      sessionStorage.setItem(DRAFT_MARK, '1');
    } catch {
      // Not restored after a reload, nothing else.
    }
  };
  return {
    load: () => (restoring ? tx('readonly', (s) => s.get(name)) : Promise.resolve(undefined)),
    save(record) {
      mark();
      return tx('readwrite', (s) => s.put(record, name));
    },
    getFile: (id) => tx('readonly', (s) => s.get(key(id))),
    putFile(id, file) {
      mark();
      return tx('readwrite', (s) => s.put(file, key(id)));
    },
    deleteFile: (id) => tx('readwrite', (s) => s.delete(key(id))),
    /** Removes the record and every file of this tool. */
    clear: () => tx('readwrite', (s) => s.delete(IDBKeyRange.bound(name, key('\uffff')))),
  };
}

/** Removes every tool's saved work. */
function clearDraft() {
  return tx('readwrite', (s) => s.clear());
}

// Chromium, Safari and Firefox word a module that cannot be fetched differently.
const MISSING_PART = /dynamically imported module|Importing a module script failed|module script/i;

/**
 * When `error` says a part of the page could not be fetched, which happens to a page opened before a
 * new version was published (the site then no longer has the old parts), reloads it once onto the new
 * version and returns true. The open tool and its files come back after the reload.
 */
export function reloadForUpdate(error) {
  if (!MISSING_PART.test(String(error?.message || error || ''))) return false;
  try {
    // Missing again right after reloading is a real failure, which the tool shows.
    if (Date.now() - (Number(sessionStorage.getItem('reloaded-at')) || 0) < 30_000) return false;
    sessionStorage.setItem('reloaded-at', String(Date.now()));
    sessionStorage.setItem('updated', '1');
  } catch {
    return false;
  }
  location.reload();
  return true;
}
