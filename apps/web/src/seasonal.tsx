/**
 * CH102 Temporada navideña (1 dic – 6 ene): al abrir chaggu, una intro de ~6 s con cielo estrellado, nieve, Santa
 * cruzando en su trineo y pingüinos caminando abajo; después queda un toque sutil (gorrito en el logo y destellos).
 * Todo es SVG propio. Respeta «reducir movimiento», se toca para cerrar y sale una vez al día por dispositivo.
 * Forzar en desarrollo: ?navidad=1 (siempre) o ?navidad=0 (nunca).
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { getLang } from './i18n.ts';
import './seasonal.css';

const KEY = 'chaggu.xmas.seen';
const OFF = 'chaggu.xmas.off';

export function isChristmasSeason(d = new Date()) {
  const m = d.getMonth(), day = d.getDate();
  return (m === 11 && day >= 1) || (m === 0 && day <= 6);
}

// El parámetro se guarda al cargar: el arnés y los redirects cambian la URL antes de montar la app.
const FORCE = 'chaggu.xmas.force';
try { const v = new URLSearchParams(location.search).get('navidad'); if (v === '1' || v === '0') sessionStorage.setItem(FORCE, v); } catch { /* sin almacenamiento */ }
function forced(): boolean | null {
  try { const v = sessionStorage.getItem(FORCE); return v === '1' ? true : v === '0' ? false : null; } catch { return null; }
}
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };

/** ¿Está prendido el tema de temporada? (Ajustes puede apagarlo). */
export function seasonalOn() { const f = forced(); return f ?? (isChristmasSeason() && read(OFF) !== '1'); }
export function setSeasonalOff(off: boolean) { write(OFF, off ? '1' : '0'); document.documentElement.toggleAttribute('data-xmas', !off && isChristmasSeason()); }

/** Pone data-xmas en <html> (decoraciones sutiles vía CSS) y decide si toca la intro hoy. */
export function useSeasonal() {
  const [intro, setIntro] = useState(false);
  useEffect(() => {
    const on = seasonalOn();
    document.documentElement.toggleAttribute('data-xmas', on);
    if (!on) return;
    const today = new Date().toISOString().slice(0, 10);
    if (forced() || read(KEY) !== today) { setIntro(true); write(KEY, today); }
  }, []);
  return { intro, close: () => setIntro(false) };
}

const rand = (seed: number) => { const x = Math.sin(seed * 9301 + 49297) * 233280; return x - Math.floor(x); };

export function ChristmasIntro({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    const a = setTimeout(() => setLeaving(true), reduce ? 2200 : 6200);
    const b = setTimeout(onDone, reduce ? 2700 : 6900);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [onDone, reduce]);
  const close = () => { setLeaving(true); setTimeout(onDone, 450); };
  const en = getLang() === 'en';
  return (
    <div className={`xmas-intro${leaving ? ' is-leaving' : ''}${reduce ? ' is-still' : ''}`} onClick={close} role="dialog" aria-label={en ? 'Merry Christmas from chaggu' : 'Feliz Navidad de parte de chaggu'}>
      <div className="xmas-sky" aria-hidden>
        {Array.from({ length: 46 }, (_, i) => (
          <span key={i} className="xmas-star" style={{ left: `${rand(i) * 100}%`, top: `${rand(i + 99) * 62}%`, '--s': `${0.5 + rand(i + 7) * 1.2}`, animationDelay: `${rand(i + 3) * 2.4}s` } as CSSProperties} />
        ))}
        {Array.from({ length: 60 }, (_, i) => (
          <span key={`f${i}`} className="xmas-flake" style={{ left: `${rand(i + 300) * 100}%`, '--d': `${5 + rand(i + 11) * 6}s`, '--x': `${(rand(i + 5) - 0.5) * 80}px`, '--z': `${2 + rand(i + 17) * 4}px`, animationDelay: `${-rand(i + 21) * 8}s` } as CSSProperties} />
        ))}
        <div className="xmas-moon" />
      </div>
      <div className="xmas-sleigh-path" aria-hidden><Sleigh /></div>
      <div className="xmas-message">
        <div className="xmas-title">{en ? 'Merry Christmas' : 'Feliz Navidad'}</div>
        <div className="xmas-sub">{en ? 'from all of us at chaggu ✨' : 'de parte de todo el equipo de chaggu ✨'}</div>
      </div>
      <div className="xmas-ground" aria-hidden>
        <svg className="xmas-hills" viewBox="0 0 1200 120" preserveAspectRatio="none"><path d="M0 70 Q 150 20 300 60 T 600 55 T 900 50 T 1200 60 V120 H0Z" fill="#eef4fb" /><path d="M0 90 Q 200 55 420 85 T 820 80 T 1200 88 V120 H0Z" fill="#ffffff" /></svg>
        <div className="xmas-penguins">
          <Penguin hat delay={0} />
          <Penguin scarf delay={0.35} small />
          <Penguin delay={0.7} smaller />
        </div>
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
