import './lib/zod-config'; // first: before anything validates with zod
import './lib/motion';
import { keepFocus } from './lib/focus';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './styles/base.css';
import './styles/pages.css';
import './styles/access.css';

keepFocus();

// After CIC was updated, an open page asks for code files that no longer exist: load the new page instead (once, not in a loop).
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('cic.reloaded') ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem('cic.reloaded', String(Date.now()));
  event.preventDefault();
  location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
