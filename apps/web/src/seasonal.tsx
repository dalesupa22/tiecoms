/**
 * CH102 Comunicados (docs/COMUNICADOS.md): al abrir chaggu se pide al servidor el comunicado vigente (Navidad,
 * lanzamientos, fechas especiales…) y se muestra según su frecuencia. Todo se controla desde el panel del equipo de
 * chaggu (/comunicados): cambiar textos, colores, fechas o apagarlo no requiere publicar otra versión.
 * - Escena «christmas»: SVG propio con los parámetros de la campaña (textos, cielo, estrellas, nieve, trineo, pingüinos).
 * - «html»: HTML/CSS/JS libre en un iframe aislado (sandbox allow-scripts, origen opaco); se cierra con
 *   parent.postMessage({ type: 'chaggu:close' }, '*'), con «Saltar» o a los 30 s.
 * Respeta «reducir movimiento» y el apagado personal. Desarrollo: ?comunicado=navidad muestra la escena por defecto.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { ChristmasParams, type AnnouncementDTO, type AnnouncementPlatform } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import { getLang } from './i18n.ts';
import { live, pickAnnouncement, dueAndMark } from './announcement-logic.ts';
import './seasonal.css';

const OFF = 'chaggu.ann.off';
const LEGACY_OFF = 'chaggu.xmas.off';
const CACHE = 'chaggu.ann.cache';
const FORCE = 'chaggu.ann.force';

const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };

// El parámetro se guarda al cargar: el arnés y los redirects cambian la URL antes de montar la app.
try { const v = new URLSearchParams(location.search).get('comunicado'); if (v) sessionStorage.setItem(FORCE, v); } catch { /* sin almacenamiento */ }
const forced = () => { try { return sessionStorage.getItem(FORCE); } catch { return null; } };

const annPlatform = (): AnnouncementPlatform => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window ? 'desktop' : 'web';

/** ¿La persona apagó las animaciones de temporada? (Ajustes). */
export function announcementsOff() { return read(OFF) === '1' || read(LEGACY_OFF) === '1'; }
export function setAnnouncementsOff(off: boolean) { write(OFF, off ? '1' : '0'); if (off) { document.documentElement.removeAttribute('data-xmas'); setSleighEvery(null); } }

async function fetchActive(signedIn: boolean): Promise<AnnouncementDTO[]> {
  try {
    const r = await Promise.race([
      client.loadAnnouncements(annPlatform(), signedIn),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
    ]);
    write(CACHE, JSON.stringify(r.announcements));
    return r.announcements;
  } catch {
    // Sin red: la última respuesta, filtrada por sus fechas (la Navidad se ve aunque abra sin conexión).
    try { return (JSON.parse(read(CACHE) ?? '[]') as AnnouncementDTO[]).filter((a) => live(a) && (signedIn || a.signedOut)); } catch { return []; }
  }
}

/**
 * Santa en el fondo del chat (param chatSleigh): cada cuántos segundos cruza, o null si no hay Navidad vigente que lo
 * pida. En desarrollo, ?trineo=<segundos> lo fuerza para verlo sin esperar.
 */
let sleighEvery: number | null = null;
const sleighSubs = new Set<() => void>();
function setSleighEvery(v: number | null) { sleighEvery = v; sleighSubs.forEach((f) => f()); }
try { const v = Number(new URLSearchParams(location.search).get('trineo')); if (import.meta.env.DEV && v > 0) sessionStorage.setItem('chaggu.ann.trineo', String(v)); } catch { /* sin almacenamiento */ }
const devSleigh = () => { try { return Number(sessionStorage.getItem('chaggu.ann.trineo')) || null; } catch { return null; } };
function chatSleighFrom(list: AnnouncementDTO[]) {
  const a = list.find((x) => live(x) && x.kind === 'scene' && x.scene === 'christmas');
  const p = a ? ChristmasParams.safeParse(a.params ?? {}).data : undefined;
  return p?.chatSleigh ? p.chatSleighEveryS : null;
}

const DEV_CHRISTMAS: AnnouncementDTO = {
  id: 'dev', revision: 1, kind: 'scene', scene: 'christmas', params: {}, frameUrl: null, frequency: 'every_open',
  startsAt: '2000-01-01T00:00:00Z', endsAt: '2100-01-01T00:00:00Z', priority: 0, signedOut: true,
};

/**
 * Pide el comunicado vigente una vez por apertura, cuando ya se sabe si hay sesión. `hat`: gorrito del logo mientras
 * haya una Navidad vigente (aunque hoy ya se haya visto la intro).
 */
export function useAnnouncement(status: string) {
  const [current, setCurrent] = useState<AnnouncementDTO | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || (status !== 'ready' && status !== 'anonymous')) return;
    asked.current = true;
    const f = forced();
    if (f === 'navidad') { document.documentElement.setAttribute('data-xmas', ''); setSleighEvery(devSleigh() ?? chatSleighFrom([DEV_CHRISTMAS])); setCurrent(DEV_CHRISTMAS); return; }
    if (announcementsOff()) { if (devSleigh()) setSleighEvery(devSleigh()); return; }
    void fetchActive(status === 'ready').then((list) => {
      const hat = list.some((a) => live(a) && a.kind === 'scene' && a.scene === 'christmas' && (a.params as { logoHat?: boolean }).logoHat !== false);
      document.documentElement.toggleAttribute('data-xmas', hat);
      setSleighEvery(devSleigh() ?? chatSleighFrom(list));
      const pick = f ? list.find((a) => a.id === f) ?? null : pickAnnouncement(list);
      if (pick && (f || dueAndMark(pick))) setCurrent(pick);
    });
  }, [status]);
  return { current, close: () => setCurrent(null) };
}

/** Un comunicado a pantalla completa (también lo usa la vista previa del panel). */
export function AnnouncementView({ a, onDone }: { a: AnnouncementDTO; onDone: () => void }) {
  if (a.kind === 'html' && a.frameUrl) return <HtmlAnnouncement frameUrl={a.frameUrl} onDone={onDone} />;
  if (a.scene === 'christmas') return <ChristmasIntro params={a.params} onDone={onDone} />;
  return null;
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function HtmlAnnouncement({ frameUrl, onDone }: { frameUrl: string; onDone: () => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [leaving, setLeaving] = useState(false);
  const close = () => { setLeaving(true); setTimeout(onDone, 400); };
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if (e.source === ref.current?.contentWindow && (e.data as { type?: string } | null)?.type === 'chaggu:close') close(); };
    window.addEventListener('message', onMsg);
    const max = setTimeout(close, 30_000);
    return () => { window.removeEventListener('message', onMsg); clearTimeout(max); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const theme = document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const src = `${client.apiOrigin}${frameUrl}#lang=${getLang()}&platform=${annPlatform()}&theme=${theme}&reducedMotion=${reducedMotion() ? 1 : 0}`;
  return (
    <div className={`ann-html${leaving ? ' is-leaving' : ''}`} role="dialog">
      <iframe ref={ref} src={src} sandbox="allow-scripts" referrerPolicy="no-referrer" title="chaggu" />
      <button className="xmas-skip" onClick={close}>{getLang() === 'en' ? 'Skip' : 'Saltar'}</button>
    </div>
  );
}

/**
 * Capa detrás de los mensajes del chat abierto: de vez en cuando pasa una «visita» de Navidad, pequeña y tenue, sin
 * recibir clics. Se turnan: Santa en trineo (arriba), un reno trotando abajo, Santa a media altura, pingüinos
 * caminando y una nevada corta. La primera llega a los ~6 s de abrir el chat; luego cada chatSleighEveryS (±30 %),
 * solo con la ventana a la vista. Con «reducir movimiento» no se muestra.
 */
const VISITS = ['sleigh', 'reindeer', 'sleigh-low', 'penguins', 'snow'] as const;
type Visit = typeof VISITS[number];
let visitTurn = 0;
export function ChatSleigh() {
  const every = useSyncExternalStore((f) => { sleighSubs.add(f); return () => { sleighSubs.delete(f); }; }, () => sleighEvery);
  const [visit, setVisit] = useState<{ n: number; kind: Visit } | null>(null);
  useEffect(() => {
    if (!every || reducedMotion()) return;
    let t: ReturnType<typeof setTimeout>;
    const next = (ms: number) => { t = setTimeout(() => {
      if (document.visibilityState === 'visible') { const n = visitTurn++; setVisit({ n, kind: VISITS[n % VISITS.length]! }); }
      next(every * 1000 * (0.7 + Math.random() * 0.6));
    }, ms); };
    next(Math.min(6000, every * 1000));
    return () => clearTimeout(t);
  }, [every]);
  if (!every || !visit) return null;
  const done = (e: { target: EventTarget; currentTarget: EventTarget }) => { if (e.target === e.currentTarget) setVisit(null); };
  const k = visit.kind;
  return (
    <div className="chat-sleigh" aria-hidden>
      {(k === 'sleigh' || k === 'sleigh-low') && <div key={visit.n} className={`chat-sleigh-path${k === 'sleigh-low' ? ' low' : ''}`} onAnimationEnd={done}><Sleigh /></div>}
      {k === 'reindeer' && <div key={visit.n} className="chat-visit chat-reindeer" onAnimationEnd={done}><LoneReindeer /></div>}
      {k === 'penguins' && <div key={visit.n} className="chat-visit chat-penguins" onAnimationEnd={done}><Penguin hat delay={0} /><Penguin scarf delay={0.2} small /></div>}
      {k === 'snow' && <div key={visit.n} className="chat-snow" onAnimationEnd={done}>
        {Array.from({ length: 34 }, (_, i) => (
          <span key={i} className="xmas-flake" style={{ left: `${rand(i + 500) * 100}%`, '--d': `${6 + rand(i + 31) * 5}s`, '--x': `${(rand(i + 9) - 0.5) * 60}px`, '--z': `${3 + rand(i + 13) * 4}px`, animationDelay: `${rand(i + 41) * 4}s` } as CSSProperties} />
        ))}
      </div>}
    </div>
  );
}

function LoneReindeer() {
  return (
    <svg viewBox="-4 -12 72 60" width="96" height="80">
      <g className="xmas-reindeer">
        <ellipse cx="24" cy="22" rx="22" ry="10" fill="#8a5a36" />
        <path d="M40 16 l10 -12 l6 3 l-6 14z" fill="#8a5a36" />
        <circle cx="54" cy="8" r="6" fill="#8a5a36" />
        <circle cx="59" cy="9" r="2.6" fill="#ff3b30" />
        <circle cx="52" cy="6" r="1" fill="#2a1a0e" />
        <path d="M50 3 l-3 -9 M50 3 l3 -8 M47 -6 l-4 -2 M53 -5 l3 -4" stroke="#5a3a20" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M30 13 q4 4 10 2" stroke="#d8352a" strokeWidth="3" fill="none" strokeLinecap="round" />
        <circle cx="36" cy="17" r="2" fill="#f2b632" />
        <path className="leg a" d="M10 30 l-4 12 M18 31 l-1 12" stroke="#6b4428" strokeWidth="3" strokeLinecap="round" />
        <path className="leg b" d="M32 30 l4 12 M38 29 l6 11" stroke="#6b4428" strokeWidth="3" strokeLinecap="round" />
        <path d="M2 18 q-5 -2 -4 4" stroke="#8a5a36" strokeWidth="3" fill="none" strokeLinecap="round" />
      </g>
    </svg>
  );
}

const rand = (seed: number) => { const x = Math.sin(seed * 9301 + 49297) * 233280; return x - Math.floor(x); };

export function ChristmasIntro({ params, onDone }: { params?: Record<string, unknown>; onDone: () => void }) {
  const p = ChristmasParams.safeParse(params ?? {}).data ?? ChristmasParams.parse({});
  const [leaving, setLeaving] = useState(false);
  const reduce = reducedMotion();
  const dur = p.durationMs;
  useEffect(() => {
    const a = setTimeout(() => setLeaving(true), reduce ? 2200 : dur);
    const b = setTimeout(onDone, reduce ? 2700 : dur + 700);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [onDone, reduce, dur]);
  const close = () => { setLeaving(true); setTimeout(onDone, 450); };
  const en = getLang() === 'en';
  const txt = (t: { es: string; en: string }) => (en && t.en) || t.es;
  const title = txt(p.title);
  const style = { '--dur': `${dur}ms`, background: `radial-gradient(120% 80% at 50% 0%, ${p.sky[0]} 0%, ${p.sky[1]} 45%, ${p.sky[2]} 100%)` } as CSSProperties;
  const penguins = [<Penguin key="h" hat delay={0} />, <Penguin key="s" scarf delay={0.35} small />, <Penguin key="m" delay={0.7} smaller />].slice(0, p.penguins);
  return (
    <div className={`xmas-intro${leaving ? ' is-leaving' : ''}${reduce ? ' is-still' : ''}`} style={style} onClick={close} role="dialog" aria-label={title}>
      <div className="xmas-sky" aria-hidden>
        {Array.from({ length: p.stars }, (_, i) => (
          <span key={i} className="xmas-star" style={{ left: `${rand(i) * 100}%`, top: `${rand(i + 99) * 62}%`, '--s': `${0.5 + rand(i + 7) * 1.2}`, animationDelay: `${rand(i + 3) * 2.4}s` } as CSSProperties} />
        ))}
        {Array.from({ length: p.snow }, (_, i) => (
          <span key={`f${i}`} className="xmas-flake" style={{ left: `${rand(i + 300) * 100}%`, '--d': `${5 + rand(i + 11) * 6}s`, '--x': `${(rand(i + 5) - 0.5) * 80}px`, '--z': `${2 + rand(i + 17) * 4}px`, animationDelay: `${-rand(i + 21) * 8}s` } as CSSProperties} />
        ))}
        {p.moon && <div className="xmas-moon" />}
      </div>
      {p.sleigh && <div className="xmas-sleigh-path" aria-hidden><Sleigh /></div>}
      <div className="xmas-message">
        <div className="xmas-title">{title}</div>
        {txt(p.subtitle) && <div className="xmas-sub">{txt(p.subtitle)}</div>}
      </div>
      <div className="xmas-ground" aria-hidden>
        <svg className="xmas-hills" viewBox="0 0 1200 120" preserveAspectRatio="none"><path d="M0 70 Q 150 20 300 60 T 600 55 T 900 50 T 1200 60 V120 H0Z" fill="#eef4fb" /><path d="M0 90 Q 200 55 420 85 T 820 80 T 1200 88 V120 H0Z" fill="#ffffff" /></svg>
        {penguins.length > 0 && <div className="xmas-penguins">{penguins}</div>}
      </div>
      <button className="xmas-skip" onClick={(e) => { e.stopPropagation(); close(); }}>{en ? 'Skip' : 'Saltar'}</button>
    </div>
  );
}

function Sleigh() {
  return (
    <svg className="xmas-sleigh" viewBox="0 0 340 110" width="340" height="110">
      <defs>
        <linearGradient id="xs-red" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#e2473a" /><stop offset="1" stopColor="#a8231a" /></linearGradient>
      </defs>
      {/* Riendas */}
      <path d="M118 62 C 150 50, 185 52, 210 58" stroke="#7a4b2a" strokeWidth="1.6" fill="none" />
      {/* Renos */}
      {[0, 70].map((x, i) => (
        <g key={i} transform={`translate(${200 + x} ${38 + i * 4})`} className={`xmas-reindeer r${i}`}>
          <ellipse cx="24" cy="22" rx="22" ry="10" fill="#8a5a36" />
          <path d="M40 16 l10 -12 l6 3 l-6 14z" fill="#8a5a36" />
          <circle cx="54" cy="8" r="6" fill="#8a5a36" />
          <circle cx="59" cy="9" r="2.4" fill={i === 1 ? '#ff3b30' : '#3b2414'} />
          <path d="M50 3 l-3 -9 M50 3 l3 -8 M47 -6 l-4 -2 M53 -5 l3 -4" stroke="#5a3a20" strokeWidth="1.8" strokeLinecap="round" />
          <path className="leg a" d="M10 30 l-4 12 M18 31 l-1 12" stroke="#6b4428" strokeWidth="3" strokeLinecap="round" />
          <path className="leg b" d="M32 30 l4 12 M38 29 l6 11" stroke="#6b4428" strokeWidth="3" strokeLinecap="round" />
        </g>
      ))}
      {/* Trineo */}
      <path d="M20 58 h86 q16 0 16 -16 v-6 h-10 v6 q0 6 -6 6 h-80z" fill="url(#xs-red)" />
      <path d="M14 76 h100 q14 0 18 -10" stroke="#d9b45b" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M30 60 v14 M96 60 v14" stroke="#d9b45b" strokeWidth="3" />
      {/* Santa */}
      <circle cx="62" cy="36" r="17" fill="#d8352a" />
      <circle cx="62" cy="18" r="10" fill="#f6d2b5" />
      <path d="M53 22 q9 16 18 0 q-2 10 -9 12 q-7 -2 -9 -12z" fill="#ffffff" />
      <path d="M52 15 q10 -18 24 -4 l-4 2 q-8 -8 -18 4z" fill="#d8352a" />
      <circle cx="78" cy="12" r="3.4" fill="#ffffff" />
      <rect x="51" y="13" width="22" height="4" rx="2" fill="#ffffff" />
      <path className="xmas-wave" d="M76 34 q10 -6 12 -16" stroke="#d8352a" strokeWidth="6" strokeLinecap="round" fill="none" />
      {/* Saco de regalos */}
      <circle cx="32" cy="38" r="13" fill="#6b4d2e" />
      <rect x="24" y="22" width="10" height="9" rx="1.5" fill="#2f9e6a" /><rect x="34" y="20" width="9" height="10" rx="1.5" fill="#f2b632" />
      {/* Estela */}
      {[0, 1, 2, 3, 4, 5].map((i) => <circle key={i} className="xmas-trail" cx={-6 - i * 14} cy={62 + (i % 2) * 6} r={2.6 - i * 0.3} fill="#ffe9a8" style={{ animationDelay: `${i * 0.08}s` }} />)}
    </svg>
  );
}

function Penguin({ hat, scarf, delay, small, smaller }: { hat?: boolean; scarf?: boolean; delay: number; small?: boolean; smaller?: boolean }) {
  const scale = smaller ? 0.7 : small ? 0.85 : 1;
  return (
    <div className="xmas-penguin" style={{ '--d': `${delay}s`, '--k': scale } as CSSProperties}>
      <svg viewBox="0 0 60 80" width="60" height="80">
        <g className="xmas-waddle">
          <ellipse cx="30" cy="48" rx="20" ry="26" fill="#1f2430" />
          <ellipse cx="30" cy="52" rx="13" ry="20" fill="#ffffff" />
          <circle cx="30" cy="22" r="15" fill="#1f2430" />
          <ellipse cx="30" cy="25" rx="10" ry="9" fill="#ffffff" />
          <circle cx="25.5" cy="22" r="2.2" fill="#1f2430" /><circle cx="34.5" cy="22" r="2.2" fill="#1f2430" />
          <circle cx="26.2" cy="21.3" r=".7" fill="#fff" /><circle cx="35.2" cy="21.3" r=".7" fill="#fff" />
          <path d="M27 27 l3 4 l3 -4z" fill="#f59e0b" />
          <ellipse cx="22" cy="29" rx="2.6" ry="1.6" fill="#ffb4b4" opacity=".7" /><ellipse cx="38" cy="29" rx="2.6" ry="1.6" fill="#ffb4b4" opacity=".7" />
          <path className="xmas-flip l" d="M11 42 q-7 12 -3 20 q5 -6 6 -16z" fill="#1f2430" />
          <path className="xmas-flip r" d="M49 42 q7 12 3 20 q-5 -6 -6 -16z" fill="#1f2430" />
          {scarf && <><path d="M17 33 q13 7 26 0 v5 q-13 7 -26 0z" fill="#d8352a" /><rect x="34" y="36" width="6" height="12" rx="2" fill="#d8352a" /></>}
          {hat && <><path d="M17 14 q12 -20 27 -2 l2 3 q-14 -6 -29 -1z" fill="#d8352a" /><path d="M42 12 q8 4 6 12" stroke="#d8352a" strokeWidth="5" fill="none" strokeLinecap="round" /><circle cx="48" cy="25" r="3.6" fill="#fff" /><rect x="15" y="12" width="30" height="5" rx="2.5" fill="#fff" /></>}
        </g>
        <ellipse className="xmas-foot l" cx="23" cy="75" rx="6" ry="2.6" fill="#f59e0b" />
        <ellipse className="xmas-foot r" cx="37" cy="75" rx="6" ry="2.6" fill="#f59e0b" />
      </svg>
    </div>
  );
}
