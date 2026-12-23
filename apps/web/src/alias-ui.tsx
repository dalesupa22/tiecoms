import type { CSSProperties } from 'react';
import type { AnonAliasDTO } from '@tiecoms/contracts';
import { companyInk } from './companies.ts';
import './companies.css';

/** Cómo se ve un alias (CH125): su animal sobre su color. Igual en los grupos anónimos y en el chat. `gone`: ya no hay a quién mostrar. */
export function AliasFace({ a, size, gone = false }: { a: AnonAliasDTO | null; size: number; gone?: boolean }) {
  const style: CSSProperties = { width: size, height: size, borderRadius: 99, fontSize: Math.round(size * .56) };
  return <span className={`co-logo ${a ? '' : 'anon-nobody'}`} aria-hidden style={a ? { ...style, background: `color-mix(in srgb, ${a.color} 22%, #fff)`, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${a.color} 34%, transparent)` } : style}>{a?.emoji ?? (gone ? '' : '🎭')}</span>;
}
/** Su color para escribir el nombre: uno en claro y otro en oscuro (`.co-ink`, companies.css). */
export const inkOfAlias = (a: AnonAliasDTO) => { const ink = companyInk({ colorBg: a.color, colorFg: a.color }); return { '--co': ink.light, '--co-dark': ink.dark } as CSSProperties; };
