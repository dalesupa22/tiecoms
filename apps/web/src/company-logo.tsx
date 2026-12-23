import type { CSSProperties } from 'react';
import { apiUrl } from './app-client.ts';

/** Logo de una empresa (el que subió en «Configura tu empresa») o sus iniciales (`mark`, las mismas de toda la app) con su color. */
export function CompanyLogo({ c, size = 20 }: { c: { name: string; mark?: string; logoUrl: string | null; color: string }; size?: number }) {
  const text = c.mark || c.name.slice(0, 1).toUpperCase(), style = { width: size, height: size, '--c': c.color, fontSize: Math.round(size * (text.length > 1 ? 0.38 : 0.46)) } as CSSProperties;
  if (c.logoUrl) return <img className="co-logo" src={c.logoUrl.startsWith('/api/') ? apiUrl(c.logoUrl) : c.logoUrl} alt="" style={style} title={c.name} />;
  return <span className="co-logo mono" style={style} title={c.name}>{text}</span>;
}
