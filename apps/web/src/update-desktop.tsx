import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { client } from './app-client.ts';
import { locale, t } from './i18n.ts';
import { calling, holding, loose, unsaved } from './leaving.ts';
import { toast } from './menu.tsx';
import { typing, watchTyping } from './typing.ts';
import { native } from './updater-native.ts';
import { createUpdater, desktopCode, type Busy, type Release, type Step } from './updater.ts';

/**
 * La franja de la app de computador (docs/ACTUALIZAR.md). Compara la versión instalada con /app-version al volver a la ventana y cada 5
 * minutos; la nueva se baja callada y, ya lista, un toque la instala y vuelve a abrir (updater.ts). Si aquí no se puede, lleva a la descarga.
 * El paso vive aquí y no en el componente: cambiar de pantalla o cerrar sesión no empieza de cero.
 */
const EVERY = 5 * 60_000, SLOW = 15_000;
let step: Step = { at: 'none' };
const listeners = new Set<() => void>(), listen = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const emit = () => listeners.forEach((l) => l());
/** Hay una pregunta abierta en la franja («se pierde lo que no has enviado»). */
let answer: ((ok: boolean) => void) | null = null;
const within = <T,>(job: Promise<T>) => new Promise<T>((ok, no) => { const timer = setTimeout(() => no(new Error('demora')), SLOW); job.then(ok, no).finally(() => clearTimeout(timer)); });

async function published(): Promise<Release | null> {
  const mine = desktopCode(await (await import('@tauri-apps/api/app')).getVersion()), platform = navigator.userAgent.includes('Mac') ? 'mac' : 'windows';
  const r = await within(client.request<{ latestVersion: string; latestBuild: number; url: string }>(`/app-version?platform=${platform}&lang=${locale()}`));
  return mine && r.latestBuild > mine ? { version: r.latestVersion, url: r.url } : null;
}
async function busy(): Promise<Busy> {
  if (calling.size) return 'call';
  // Al entrar todavía no hay nada que perder (ni dónde pintar la pregunta).
  if (!client.getState().data) return null;
  // Lo que ya va saliendo casi siempre termina en un momento.
  for (let i = 0; i < 10 && client.sending; i++) await new Promise((r) => setTimeout(r, 150));
  return client.sending || unsaved() || loose.size || typing() || [...holding].some((has) => has()) ? 'unsaved' : null;
}
const BACK = 'chaggu:volver';
const updater = createUpdater({
  published, busy,
  native: {
    ...native,
    install: async (version) => {
      // La caja del chat guarda su borrador con un respiro: que alcance. Y al abrir se vuelve a donde estaba.
      window.dispatchEvent(new Event('pagehide'));
      try { localStorage.setItem(BACK, JSON.stringify({ path: location.pathname + location.search, at: Date.now() })); } catch { /* sin almacenamiento, abre en el inicio */ }
      await new Promise((r) => setTimeout(r, 300));
      await native.install(version);
    },
  },
  ask: () => new Promise<boolean>((done) => { answer = (ok) => { answer = null; emit(); done(ok); }; emit(); }),
  say: (why) => toast(t(why === 'call' ? 'update.inCall' : why === 'offline' ? 'update.offline' : 'update.gone')),
  show: (s) => { step = s; emit(); },
});
/** Al volver a abrir después de actualizarse, una sola vez: la pantalla en la que estaba (desktop.ts). */
export function backAfterUpdate(): string | null {
  try {
    const was = JSON.parse(localStorage.getItem(BACK) ?? 'null') as { path?: unknown; at?: unknown } | null;
    localStorage.removeItem(BACK);
    return typeof was?.path === 'string' && /^\/(?!\/)/.test(was.path) && typeof was.at === 'number' && Date.now() - was.at < EVERY ? was.path : null;
  } catch { return null; }
}

let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  watchTyping();
  const look = () => { if (document.visibilityState === 'visible') void updater.look(); };
  setInterval(look, EVERY);
  document.addEventListener('visibilitychange', look);
  window.addEventListener('focus', look);
  look();
}
export function DesktopUpdateBanner() {
  const now = useSyncExternalStore(listen, () => step);
  const asking = useSyncExternalStore(listen, () => answer);
  useEffect(watch, []);
  if (asking) return (
    <div className="update-bar" role="alertdialog" aria-label={t('update.loose')}>
      <span className="grow">{t('update.loose')}</span>
      <button type="button" className="btn small" autoFocus onClick={() => asking(false)}>{t('update.wait')}</button>
      <button type="button" className="btn small primary" onClick={() => asking(true)}>{t('update.now')}</button>
    </div>
  );
  return <UpdateBar step={now} go={() => void updater.go()} />;
}

const SAYS = { getting: 'update.getting', ready: 'update.ready', checking: 'update.ready', installing: 'update.installing' } as const;
/** La franja en cada paso. */
export function UpdateBar({ step: s, go }: { step: Step; go: () => void }) {
  const bar = useRef<HTMLDivElement>(null), inside = useRef(false);
  // Con teclado: si lo que tenía el foco se quitó al cambiar de paso, el foco sigue en la franja.
  useLayoutEffect(() => { if (inside.current && !bar.current?.contains(document.activeElement)) bar.current?.querySelector<HTMLElement>('a, button')?.focus(); }, [s.at]);
  if (s.at === 'none') return null;
  const moving = s.at === 'getting' || s.at === 'checking' || s.at === 'installing';
  const says = t(s.at === 'byHand' ? (s.failed ? 'update.failed' : 'update.desktop') : SAYS[s.at], { v: s.version });
  return (
    <div className="update-bar" ref={bar} onFocus={() => { inside.current = true; }} onBlur={(e) => { if (e.relatedTarget) inside.current = false; }}>
      <span aria-hidden>✨</span>
      <span className="grow" role="status">{says}</span>
      {s.at === 'getting' && <span className="update-pct" aria-hidden>{s.percent} %</span>}
      {s.at === 'byHand' ? <a className="btn small primary" href={s.url} target="_blank" rel="noopener noreferrer">{t('update.download')}</a>
        // Sigue ahí mientras se instala: quitarlo dejaría sin foco a quien usa el teclado.
        : s.at !== 'getting' && <button type="button" className="btn small primary" aria-disabled={moving || undefined} onClick={() => { if (!moving) go(); }}>{t('update.now')}</button>}
      {moving && <progress className="update-line" max={100} value={s.at === 'getting' ? s.percent : undefined} aria-label={says} />}
    </div>
  );
}
