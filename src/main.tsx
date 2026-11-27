import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ensureBuiltinMetrics } from './db/repo';
import { applyTheme } from './pages/Settings';
import './styles.css';

applyTheme(localStorage.getItem('zincwork.theme'));

void ensureBuiltinMetrics().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});

// Offline support: register the service worker in production builds only.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline caching is optional */
    });
  });
}
