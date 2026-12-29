import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyTextSize } from './text-size.ts';
import { initTheme } from './theme.ts';
import { installKeyboardFit } from './keyboard.ts';
import { App } from './App.tsx';
import { desktopTarget } from './app-links.ts';
import { loadLang, t } from './i18n.ts';
import { toast } from './menu.tsx';
import { client, isDesktop, platform } from './app-client.ts';
import './styles.css';
import './chat.css';
import './inbox.css';
import './glass.css';

// En desarrollo, la pestaña que abrió el arnés (harness.html) sigue en él al recargar, en la pantalla donde iba.
if (import.meta.env.DEV) {
  const search = sessionStorage.getItem('chaggu:harness');
  if (search !== null) {
    const q = new URLSearchParams(search); q.set('to', location.pathname + location.search);
    location.replace(`/harness.html?${q}`);
    await new Promise(() => {}); // Se está yendo: que no alcance a pintar la app sin servidor.
  }
}

// La web en esta misma URL sigue disponible si el navegador bloquea el protocolo,
// la persona cancela el aviso o no tiene escritorio. No repetir al navegar dentro de la app.
if (platform === 'web' && window.top === window && !matchMedia('(display-mode: standalone)').matches) {
  const entry = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const target = desktopTarget(new URL(location.href), navigator.userAgent, navigator.maxTouchPoints, entry?.type ?? 'navigate');
  if (target) {
    const open = () => {
      try { location.assign(target); } catch { /* seguir en la web */ }
    };
    open();
    // Algunos navegadores requieren un clic explícito.
    toast(t('desktop.openPrompt'), { label: t('desktop.openApp'), run: open }, 12000);
  }
}

void client.start();
applyTextSize();
initTheme();
installKeyboardFit();
// En inglés sus textos vienen en otro archivo: se pinta cuando llegan (si fallan, sale en español en vez de nada).
void loadLang().catch(() => {}).then(() => createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>));

// Escritorio: enlaces chaggu://, contador en el Dock y avisos (la interfaz ya viene empaquetada, sin service worker).
if (isDesktop) void import('./desktop.ts').then((m) => m.initDesktop());
else if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).catch(() => {}); });
}
