import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './tokens.css';
import './styles.css';
import './theme.css';
import { App } from './App';
import { Crash } from './components/Crash';
import { loadHistories, setHistoryStore } from './drafts';
import { localPrefs } from './api';
import { flush, hydrate, storage } from './storage';

/**
 * The preferences are read from the disk before the first render.
 *
 * They used to live in `localStorage`, which answered synchronously; the file does not, so
 * the whole document is hydrated once and everything else keeps reading synchronously
 * from the cache (`storage.ts`). A failed read is not fatal: the cache starts empty, the
 * app draws its defaults, and the first write creates the file.
 */
async function start(): Promise<void> {
  try {
    await hydrate(localPrefs, window.localStorage);
  } catch (problem: unknown) {
    console.warn('[prefs] the file did not answer, starting from the defaults', problem);
  }

  // The composers' history is read once, after the preferences: a reload that restored it
  // halfway would draw an arrow that answers nothing.
  setHistoryStore({ read: storage.getItem, write: storage.setItem });
  loadHistories();

  // A window that closes inside the debounce would lose the last switch. `pagehide` is the
  // one event that fires on a close a browser can still do work in.
  window.addEventListener('pagehide', () => {
    void flush();
  });

  // The webview's own menu offers Reload, Back and Inspect: Reload throws the session
  // away and lands on the door, so a right-click on a channel used to log the reader out.
  // Text fields keep the native menu, because copy and paste is the one thing it is good
  // at there.
  document.addEventListener('contextmenu', (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
  });

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Crash>
        <App />
      </Crash>
    </StrictMode>,
  );
}

void start();
