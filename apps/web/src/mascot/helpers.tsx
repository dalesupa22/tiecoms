/** CH097 (prototipo): textos y utilidades que comparten los conceptos del avatar animado. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { BootstrapDTO, ConversationDTO, MessageDTO } from '@tiecoms/contracts';
import { locale } from '../i18n.ts';
import { personById } from '../ui.tsx';

export type ChatProps = { d: BootstrapDTO; conv: ConversationDTO; messages: MessageDTO[] };

export const L = (es: string, en: string) => (locale().startsWith('en') ? en : es);
export const first = (name?: string | null) => (name ?? '').trim().split(/\s+/)[0] ?? '';
export const textOf = (m: MessageDTO) => m.displayBody ?? m.body ?? '';
export const clip = (s: string, n = 80) => { const x = s.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x; };
export const isText = (m: MessageDTO) => m.kind === 'text' && !m.deletedAt;
export const mentionsUser = (m: MessageDTO, userId: string) => !!m.mentions?.some((x) => x.userId === userId);
export const nameOf = (d: BootstrapDTO, id: string) => first(personById(d, id)?.name) || L('alguien', 'someone');
/** **negrita** dentro de los globos. */
export const rich = (s: string): ReactNode => s.split('**').map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));

/** Quien me mencionó y todavía no le respondo (el último), o null. */
export function pendingMention(d: BootstrapDTO, messages: MessageDTO[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (!isText(m)) continue;
    if (m.authorId === d.me.id) return null;
    if (mentionsUser(m, d.me.id)) return m;
  }
  return null;
}


/** Temporizadores que mueren con el componente (y con cada «Repetir»). */
export function useTimers() {
  const ids = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => { ids.current.forEach(clearTimeout); ids.current = []; }, []);
  return {
    after: (ms: number, f: () => void) => { ids.current.push(setTimeout(f, ms)); },
    clear: () => { ids.current.forEach(clearTimeout); ids.current = []; },
  };
}
