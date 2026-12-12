/**
 * gg como personaje (CH097, prototipo): la burbuja coral del logo con ojos, brazos y patas.
 * Todo es SVG + CSS (mascot.css): sin imágenes ni librerías, se ve igual en claro y en oscuro.
 */
import { useEffect, useRef } from 'react';
import './mascot.css';

export type MascotMood = 'idle' | 'wave' | 'point' | 'think' | 'talk' | 'cheer' | 'sleep' | 'wow';

export const INK = '#17161F';
const CORAL = '#FF5A36';
const BLUSH = '#FF9C86';
const MOUTH = '#6E1A0C';

/** Estrella de cuatro puntas del logo, centrada en (cx, cy). */
const star = (cx: number, cy: number, r: number) => {
  const k = r * 0.2;
  return `M${cx} ${cy - r} Q${cx + k} ${cy - k} ${cx + r} ${cy} Q${cx + k} ${cy + k} ${cx} ${cy + r} Q${cx - k} ${cy + k} ${cx - r} ${cy} Q${cx - k} ${cy - k} ${cx} ${cy - r} Z`;
};

/** Brazo o pata: un trazo oscuro y, encima, uno coral más delgado (contorno de caricatura). */
export function Limb({ d, w = 11, className, color = CORAL }: { d: string; w?: number; className?: string; color?: string }) {
  return (
    <g className={className} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} stroke={INK} strokeWidth={w} />
      <path d={d} stroke={color} strokeWidth={w - 5.5} />
    </g>
  );
}

const ARM_L: Partial<Record<MascotMood, string>> = { cheer: 'M24 60 Q11 50 9 33', wow: 'M24 64 Q10 62 6 53' };
const ARM_R: Partial<Record<MascotMood, string>> = {
  wave: 'M96 60 Q109 52 111 34', point: 'M96 60 L117 41', cheer: 'M96 60 Q109 50 111 33',
  talk: 'M96 64 Q108 62 112 51', wow: 'M96 64 Q110 62 114 53', think: 'M96 70 Q101 87 82 83',
};
/** Brazos según el gesto (los comparten gg y los personajes de cada persona, Buddy.tsx). */
export const armLeft = (mood: MascotMood) => ARM_L[mood] ?? 'M24 66 Q13 70 11 82';
export const armRight = (mood: MascotMood) => ARM_R[mood] ?? 'M96 66 Q107 70 109 82';
export const armRightClass = (mood: MascotMood) => (mood === 'wave' ? 'm-arm-wave' : mood === 'cheer' ? 'm-arm-up' : mood === 'talk' ? 'm-arm-talk' : mood === 'point' ? 'm-arm-point' : '');

/** La boca de cada gesto. */
export function MascotMouth({ mood }: { mood: MascotMood }) {
  return mood === 'talk' ? <ellipse className="m-mouth-talk" cx="60" cy="72" rx="6" ry="5.5" fill={MOUTH} stroke={INK} strokeWidth="2.5" />
    : mood === 'cheer' ? <path d="M50 67 Q60 84 70 67 Z" fill={MOUTH} stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
    : mood === 'wave' ? <path d="M52 68 Q60 80 68 68 Z" fill={MOUTH} stroke={INK} strokeWidth="2.8" strokeLinejoin="round" />
    : mood === 'wow' ? <ellipse cx="60" cy="73" rx="4.5" ry="6" fill={MOUTH} stroke={INK} strokeWidth="2.5" />
    : mood === 'sleep' ? <circle cx="60" cy="72" r="2.6" fill={MOUTH} stroke={INK} strokeWidth="2" />
    : mood === 'think' ? <path d="M54 72 Q59 69 65 73" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
    : <path d="M52 69 Q60 77 68 69" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />;
}

/** Las pupilas miran a un punto fijo (look) o siguen el puntero (track). */
export function useMascotGaze(ref: { current: SVGSVGElement | null }, o: { track: boolean; asleep: boolean; thinking: boolean; lx?: number; ly?: number }) {
  const { track, asleep, thinking, lx, ly } = o;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = (x: number, y: number) => { el.style.setProperty('--px', `${x.toFixed(2)}px`); el.style.setProperty('--py', `${y.toFixed(2)}px`); };
    if (lx != null && ly != null) { set(lx, ly); return; }
    if (thinking) { set(2.4, -2.6); return; }
    if (!track || asleep) { set(0, 0); return; }
    let raf = 0;
    const move = (e: PointerEvent) => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const r = el.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height * 0.4);
        const dist = Math.hypot(dx, dy) || 1, k = Math.min(1, dist / 140);
        set((dx / dist) * 3.2 * k, (dy / dist) * 2.8 * k);
      });
    };
    window.addEventListener('pointermove', move, { passive: true });
    return () => { window.removeEventListener('pointermove', move); if (raf) cancelAnimationFrame(raf); };
  }, [ref, track, asleep, thinking, lx, ly]);
}

export function Mascot({ mood = 'idle', size = 96, track = true, look, compact = false, className = '', title }: {
  mood?: MascotMood;
  size?: number;
  /** Las pupilas siguen el puntero. */
  track?: boolean;
  /** Mirada fija (unidades del dibujo, ±3): gana sobre el puntero. */
  look?: { x: number; y: number } | null;
  /** Solo la burbuja con su cara: para tamaños de avatar. */
  compact?: boolean;
  className?: string;
  title?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const asleep = mood === 'sleep';
  useMascotGaze(ref, { track, asleep, thinking: mood === 'think', lx: look?.x, ly: look?.y });

  const happy = mood === 'cheer';
  const armR = armRight(mood);
  const armL = armLeft(mood);
  return (
    <svg ref={ref} className={`mascot is-${mood} ${compact ? 'is-compact' : ''} ${className}`} viewBox={compact ? '8 6 104 104' : '0 0 124 132'}
      width={size} height={compact ? size : size * (132 / 124)} role="img" aria-label={title ?? 'gg'}>
      {!compact && <ellipse className="m-shadow" cx="60" cy="125" rx="29" ry="4.5" />}
      <g className="m-all">
        {!compact && (
          <>
            <Limb d="M46 94 V113" w={12} />
            <Limb d="M74 94 V113" w={12} />
            <ellipse cx="43" cy="116.5" rx="9.5" ry="5.5" fill={CORAL} stroke={INK} strokeWidth="3" />
            <ellipse cx="77" cy="116.5" rx="9.5" ry="5.5" fill={CORAL} stroke={INK} strokeWidth="3" />
            <Limb d={armL} className={`m-arm-l ${mood === 'cheer' ? 'm-arm-up' : ''}`} />
            {mood !== 'think' && <Limb d={armR} className={`m-arm-r ${armRightClass(mood)}`} />}
          </>
        )}
        {/* La colita de la burbuja del logo: aquí hace de cola. */}
        <path d="M31 82 L13 108 L52 92 Z" fill={CORAL} stroke={INK} strokeWidth="3.5" strokeLinejoin="round" />
        <rect x="20" y="14" width="80" height="84" rx="36" fill={CORAL} stroke={INK} strokeWidth="3.5" />
        <path d="M33 39 Q37 27 49 22" fill="none" stroke="#fff" strokeOpacity=".45" strokeWidth="4" strokeLinecap="round" />
        <circle cx="33" cy="67" r="5.5" fill={BLUSH} />
        <circle cx="87" cy="67" r="5.5" fill={BLUSH} />
        {asleep ? (
          <g fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round">
            <path d="M38 52 Q46 58 54 52" /><path d="M66 52 Q74 58 82 52" />
          </g>
        ) : happy ? (
          <g fill="none" stroke={INK} strokeWidth="3.2" strokeLinecap="round">
            <path d="M38 54 Q46 44 54 54" /><path d="M66 54 Q74 44 82 54" />
          </g>
        ) : (
          <g className="m-eyes">
            <ellipse cx="46" cy="50" rx="10" ry={mood === 'wow' ? 13 : 12} fill="#fff" stroke={INK} strokeWidth="3" />
            <ellipse cx="74" cy="50" rx="10" ry={mood === 'wow' ? 13 : 12} fill="#fff" stroke={INK} strokeWidth="3" />
            <g className="m-pupils">
              <circle cx="47" cy="51.5" r="5" fill={INK} /><circle cx="75" cy="51.5" r="5" fill={INK} />
              <circle cx="48.8" cy="49.6" r="1.7" fill="#fff" /><circle cx="76.8" cy="49.6" r="1.7" fill="#fff" />
            </g>
          </g>
        )}
        <MascotMouth mood={mood} />
        {!compact && mood === 'think' && <Limb d={armR} className="m-arm-r m-arm-think" />}
      </g>
      {!compact && mood === 'think' && (
        <g className="m-stars" fill={CORAL} stroke={INK} strokeWidth="1.6" strokeLinejoin="round">
          <path d={star(109, 16, 10)} /><path d={star(118, 38, 5)} /><path d={star(94, 6, 4.5)} />
        </g>
      )}
      {!compact && asleep && (
        <g className="m-zzz" fill={INK} fontFamily="Manrope, system-ui, sans-serif" fontWeight="800">
          <text x="96" y="26" fontSize="13">z</text><text x="106" y="15" fontSize="10">z</text><text x="114" y="7" fontSize="7.5">z</text>
        </g>
      )}
    </svg>
  );
}

/** gg en el lugar de un avatar (lista de chats, margen de los mensajes): la cara, que parpadea. */
export function MascotAvatar({ size = 34 }: { size?: number }) {
  return (
    <span className="avatar mascot-avatar" style={{ width: size, height: size }}>
      <Mascot compact size={size * 1.12} track={false} />
    </span>
  );
}

const CONFETTI = ['#FF5A36', '#2F6FDB', '#1A7F51', '#F2B705', '#7C4DDB', '#FF5A36', '#0A7C87', '#F2B705', '#B83280', '#2F6FDB', '#1A7F51', '#FF5A36'];
/** Confeti corto alrededor del personaje (se monta y se desmonta con la celebración). */
export function MascotConfetti() {
  return (
    <span className="mascot-confetti" aria-hidden>
      {CONFETTI.map((c, i) => {
        const a = (i / CONFETTI.length) * Math.PI * 2 + 0.3, r = 46 + (i % 3) * 16;
        return <i key={i} style={{ background: c, ['--dx' as string]: `${Math.cos(a) * r}px`, ['--dy' as string]: `${Math.sin(a) * r - 34}px`, ['--rot' as string]: `${(i % 2 ? 1 : -1) * (160 + i * 25)}deg`, animationDelay: `${(i % 4) * 30}ms` }} />;
      })}
    </span>
  );
}
