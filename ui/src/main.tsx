import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import './tokens.css';
import './styles.css';
import './theme.css';
import { App } from './App';
import { Crash } from './components/Crash';
import { loadHistories } from './drafts';

// The composer's history is read once, before the first render: a reload that
// restored it halfway would draw an arrow that answers nothing.
loadHistories();

// The webview's own menu offers Reload, Back and Inspect: Reload throws the
// session away and lands on the door, so a right-click on a channel used to log
// the reader out. Text fields keep the native menu, because copy and paste is
// the one thing it is good at there.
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
