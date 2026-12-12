/**
 * El personaje de cada persona (CH097, prototipo): mismo trazo que gg, pero cada quien con su forma, su color
 * (el de siempre en chaggu), sus ojos y algo en la cabeza. Sale del id de la persona: no se guarda nada y la
 * misma persona se ve igual en todas partes.
 */
import { useRef, type ReactNode } from 'react';
import { INK, Limb, MascotMouth, armLeft, armRight, armRightClass, useMascotGaze, type MascotMood } from './Mascot.tsx';
import './mascot.css';

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Formas del cuerpo: dónde empieza la cabeza (top), medio ancho a la altura de los hombros y cuánto baja la cara. */
const SHAPES: { top: number; half: number; face: number; body: ReactNode }[] = [
  { top: 18, half: 38, face: 4, body: <rect x="22" y="18" width="76" height="80" rx="38" /> },
  { top: 8, half: 31, face: -2, body: <rect x="29" y="8" width="62" height="90" rx="31" /> },
  { top: 24, half: 40, face: 8, body: <rect x="20" y="24" width="80" height="74" rx="23" /> },
  { top: 12, half: 39, face: 8, body: <path d="M60 12 C83 12 100 42 100 68 C100 89 84 98 60 98 C36 98 20 89 20 68 C20 42 37 12 60 12 Z" /> },
];
const HAIR = ['#17161F', '#5B3A1E', '#C98A2B', '#8C8C94', '#B5432E', '#3B2A5A'];
const ACCENT = ['#FF5A36', '#F2B705', '#FFFFFF', '#17161F', '#35C4B5'];

/** Lo que lleva en la cabeza: 0 nada, mechón, moño, gorra, flequillo, audífonos, lazo, brote. */
function Topper({ kind, t, hair, accent }: { kind: number; t: number; hair: string; accent: string }) {
  const s = { stroke: INK, strokeWidth: 2.6, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
  switch (kind) {
    case 1: return <path d={`M48 ${t + 4} Q50 ${t - 11} 57 ${t} Q61 ${t - 15} 66 ${t} Q71 ${t - 10} 73 ${t + 4} Z`} fill={hair} {...s} />;
    case 2: return <g fill={hair} {...s}><circle cx="60" cy={t - 6} r="9.5" /><path d={`M40 ${t + 10} Q44 ${t - 2} 60 ${t - 2} Q76 ${t - 2} 80 ${t + 10} Q60 ${t + 3} 40 ${t + 10} Z`} /></g>;
    case 3: return <g fill={accent} {...s}><path d={`M33 ${t + 15} Q35 ${t - 7} 60 ${t - 7} Q85 ${t - 7} 87 ${t + 15} Z`} /><path d={`M80 ${t + 9} Q99 ${t + 8} 104 ${t + 17} L84 ${t + 16} Z`} /></g>;
    case 4: return <path d={`M29 ${t + 22} Q31 ${t - 6} 60 ${t - 6} Q89 ${t - 6} 91 ${t + 22} Q78 ${t + 8} 60 ${t + 11} Q42 ${t + 8} 29 ${t + 22} Z`} fill={hair} {...s} />;
    case 5: return <g {...s}><path d={`M25 ${t + 36} Q25 ${t - 9} 60 ${t - 9} Q95 ${t - 9} 95 ${t + 36}`} fill="none" strokeWidth="4.5" /><rect x="17" y={t + 28} width="12" height="20" rx="5" fill={accent} /><rect x="91" y={t + 28} width="12" height="20" rx="5" fill={accent} /></g>;
    case 6: return <g fill={accent} {...s}><path d={`M72 ${t + 2} L87 ${t - 8} L87 ${t + 12} Z`} /><path d={`M72 ${t + 2} L57 ${t - 8} L57 ${t + 12} Z`} /><circle cx="72" cy={t + 2} r="4.2" /></g>;
    case 7: return <g {...s}><path d={`M60 ${t + 2} Q59 ${t - 8} 64 ${t - 13}`} fill="none" strokeWidth="3" /><ellipse cx="70" cy={t - 15} rx="8" ry="4.6" transform={`rotate(-28 70 ${t - 15})`} fill="#3DA35D" /></g>;
    default: return null;
  }
}

export function Buddy({ id, color, mood = 'idle', size = 64, look, compact = false, className = '', title }: {
  /** Id de la persona: de ahí sale su aspecto. */
  id: string;
  /** Su color en chaggu (personColor). */
  color: string;
  mood?: MascotMood;
  size?: number;
  /** Hacia dónde mira (unidades del dibujo, ±3). */
  look?: { x: number; y: number } | null;
  /** Solo el cuerpo con su cara: para tamaños de avatar. */
  compact?: boolean;
  className?: string;
  title?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  useMascotGaze(ref, { track: false, asleep: mood === 'sleep', thinking: mood === 'think', lx: look?.x, ly: look?.y });
  const h = hash(id);
  const shape = SHAPES[h % SHAPES.length]!;
  const topper = (h >>> 3) % 8, eyes = (h >>> 7) % 3, glasses = (h >>> 10) % 4 === 0;
  const hair = HAIR[(h >>> 12) % HAIR.length]!, accent = ACCENT[(h >>> 16) % ACCENT.length]!;
  const big = eyes !== 2, ry = eyes === 0 ? 12 : 9.5, rx = eyes === 0 ? 10 : 8.5;
  const asleep = mood === 'sleep', happy = mood === 'cheer';
  // Los hombros siguen el ancho del cuerpo (los brazos están dibujados para un cuerpo de 76 de ancho).
  const armDx = 38 - shape.half;
  return (
    <svg ref={ref} className={`mascot buddy is-${mood} ${compact ? 'is-compact' : ''} ${className}`} viewBox={compact ? '4 -10 112 112' : '0 -8 124 140'}
      width={size} height={compact ? size : size * (140 / 124)} role="img" aria-label={title ?? ''}>
      {!compact && <ellipse className="m-shadow" cx="60" cy="125" rx="27" ry="4.5" />}
      <g className="m-all">
        {!compact && (
          <>
            <Limb d="M46 94 V113" w={12} color={color} />
            <Limb d="M74 94 V113" w={12} color={color} />
            <ellipse cx="43" cy="116.5" rx="9.5" ry="5.5" fill={color} stroke={INK} strokeWidth="3" />
            <ellipse cx="77" cy="116.5" rx="9.5" ry="5.5" fill={color} stroke={INK} strokeWidth="3" />
            <g transform={`translate(${armDx} 0)`}><Limb d={armLeft(mood)} color={color} className={`m-arm-l ${mood === 'cheer' ? 'm-arm-up' : ''}`} /></g>
            {mood !== 'think' && <g transform={`translate(${-armDx} 0)`}><Limb d={armRight(mood)} color={color} className={`m-arm-r ${armRightClass(mood)}`} /></g>}
          </>
        )}
        <g fill={color} stroke={INK} strokeWidth="3.5">{shape.body}</g>
        <g transform={`translate(0 ${shape.face})`}>
          <circle cx="34" cy="66" r="5.5" fill="#fff" fillOpacity=".3" />
          <circle cx="86" cy="66" r="5.5" fill="#fff" fillOpacity=".3" />
          {asleep ? (
            <g fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round"><path d="M38 52 Q46 58 54 52" /><path d="M66 52 Q74 58 82 52" /></g>
          ) : happy ? (
            <g fill="none" stroke={INK} strokeWidth="3.2" strokeLinecap="round"><path d="M38 54 Q46 44 54 54" /><path d="M66 54 Q74 44 82 54" /></g>
          ) : (
            <g className="m-eyes">
              {big && <ellipse cx="46" cy="50" rx={rx} ry={mood === 'wow' ? ry + 1 : ry} fill="#fff" stroke={INK} strokeWidth="3" />}
              {big && <ellipse cx="74" cy="50" rx={rx} ry={mood === 'wow' ? ry + 1 : ry} fill="#fff" stroke={INK} strokeWidth="3" />}
              <g className="m-pupils">
                <circle cx="47" cy="51.5" r={big ? 4.6 : 5.2} fill={INK} /><circle cx="75" cy="51.5" r={big ? 4.6 : 5.2} fill={INK} />
                <circle cx="48.8" cy="49.6" r="1.7" fill="#fff" /><circle cx="76.8" cy="49.6" r="1.7" fill="#fff" />
              </g>
            </g>
          )}
          {glasses && (
            <g fill="#fff" fillOpacity=".16" stroke={INK} strokeWidth="2.6">
              <circle cx="46" cy="50" r="13.5" /><circle cx="74" cy="50" r="13.5" /><path d="M59.5 50 H60.5" fill="none" />
            </g>
          )}
          <MascotMouth mood={mood} />
        </g>
        <Topper kind={topper} t={shape.top} hair={hair} accent={accent} />
        {!compact && mood === 'think' && <g transform={`translate(${-armDx} 0)`}><Limb d={armRight(mood)} color={color} className="m-arm-r m-arm-think" /></g>}
      </g>
    </svg>
  );
}

/** El personaje en el lugar de un avatar (margen de los mensajes, lista de chats). */
export function BuddyAvatar({ id, color, size = 34 }: { id: string; color: string; size?: number }) {
  return (
    <span className="avatar mascot-avatar" style={{ width: size, height: size }}>
      <Buddy id={id} color={color} compact size={size * 1.14} />
    </span>
  );
}
