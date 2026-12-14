import { Fragment, type ReactNode } from 'react';

/**
 * Formato básico como en WhatsApp: *negrilla*, _cursiva_, ~tachado~ y `código`. Las marcas se quedan en el texto
 * (se ven tenues) para que copiar y las menciones sigan usando las mismas posiciones. Las viñetas («- » o «* » al
 * inicio de línea) se pintan como «• » en MessageText.
 */
const FMT = /(`[^`\n]{1,4000}`|\*[^\s*](?:[^*\n]{0,4000}[^\s*])?\*|_[^\s_](?:[^_\n]{0,4000}[^\s_])?_|~[^\s~](?:[^~\n]{0,4000}[^\s~])?~)/g;
const FMT_TAG = { '*': 'strong', _: 'em', '~': 's', '`': 'code' } as const;
export function Formatted({ text, plain = s => s }: { text: string; plain?: (s: string) => ReactNode }) {
  const parts = text.split(FMT);
  if (parts.length === 1) return <>{plain(text)}</>;
  const out: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i < parts.length; i += 2) {
    // Dentro de una palabra o dirección, los guiones bajos no separan el texto.
    const before = parts[i - 1]!.slice(-1), after = parts[i + 1]?.[0] ?? '';
    if (/[\p{L}\p{N}]/u.test(before) || /[\p{L}\p{N}]/u.test(after)) continue;
    const part = parts[i]!;
    const mark = part[0] as keyof typeof FMT_TAG;
    const Tag = FMT_TAG[mark];
    const inside = part.slice(1, -1);
    out.push(<Fragment key={i}>{plain(parts.slice(start, i).join(''))}
      <Tag className={`fmt fmt-${Tag}`}><span className="fmt-mark">{mark}</span>{Tag === 'code' ? inside : plain(inside)}<span className="fmt-mark">{mark}</span></Tag>
    </Fragment>);
    start = i + 1;
  }
  return <>{out}{plain(parts.slice(start).join(''))}</>;
}
