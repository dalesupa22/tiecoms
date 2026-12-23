import type { AskDTO, AskKind, ConversationDTO, PendingAskDTO } from '@tiecoms/contracts';
import type { Key } from './i18n.ts';
import type { InboxRow } from './inbox.ts';

/**
 * Confirmar recibido y respuesta obligatoria (CH125): qué se debe en cada chat y cómo sale lo que uno escribe.
 *
 * La regla es una sola: lo que escribo mientras me piden respuesta ES la respuesta (sale citando ese mensaje). Un
 * «Recibido» no se da por hecho con cualquier mensaje: hay que tocarlo, porque es lo que queda en la constancia.
 */
const NONE: PendingAskDTO[] = [];
export const owedIn = (c: Pick<ConversationDTO, 'asks'>) => c.asks ?? NONE;

/** Con qué mensaje sale lo que voy a enviar. `blocked`: antes hay que tocar «Recibido». */
export function answerFor(asks: PendingAskDTO[], replyTo: string | null): { to: PendingAskDTO | null; blocked: boolean } {
  if (!asks.length) return { to: null, blocked: false };
  const to = asks.find((a) => a.messageId === replyTo) ?? asks.find((a) => a.kind === 'answer') ?? null;
  return { to, blocked: !to };
}

/** Lo que me piden en un chat o en sus hilos, y en cuál. */
export function owedOf(row: Pick<InboxRow, 'c' | 'kids' | 'wa'>): { c: ConversationDTO; ask: PendingAskDTO } | null {
  if (row.wa) return null;
  for (const c of [row.c, ...row.kids]) {
    const asks = owedIn(c), ask = asks.find((a) => a.kind === 'answer') ?? asks[0];
    if (ask) return { c, ask };
  }
  return null;
}

export type AskMood = 'wait' | 'done' | 'off';
/** Cómo va lo que pedí, en una frase. `name`: a quién, si en un grupo se le pidió a una sola persona. */
export function askStatus(ask: AskDTO, name?: string): { key: Key; params?: Record<string, string | number>; mood: AskMood; more?: { key: Key; params: Record<string, number> } } {
  const { kind, total, done, declined, seen } = ask;
  if (ask.withdrawnAt) return { key: 'ask.withdrawn', mood: 'off' };
  if (total === 1) {
    const who = name ? 'ask.who' as const : 'ask' as const, params = name ? { name } : undefined;
    if (done) return { key: `${who}.one.${kind}`, params, mood: 'done' };
    if (declined) return { key: `${who}.one.declined`, params, mood: 'off' };
    return { key: `${who}.${seen ? 'seen' : 'wait'}.${kind}`, params, mood: 'wait' };
  }
  const more = declined ? { key: declined === 1 ? 'ask.nDeclined' as const : 'ask.nDeclinedMany' as const, params: { n: declined } } : undefined;
  if (done === total) return { key: `ask.all.${kind}`, mood: 'done' };
  return { key: `ask.n.${kind}`, params: { n: done, total }, mood: done + declined === total ? 'off' : 'wait', more };
}

const NOTHING: AskKind[] = [], RECEIPT: AskKind[] = ['receipt'], BOTH: AskKind[] = ['receipt', 'answer'];
/** Lo que se puede pedir en un chat: a un bot o a uno mismo, nada; en los Avisos de una comunidad nadie más escribe. */
export function askKinds(c: Pick<ConversationDTO, 'canPost' | 'memberIds' | 'communityAccess'>, meId: string, human: (id: string) => boolean): AskKind[] {
  if (!c.canPost || !c.memberIds.some((id) => id !== meId && human(id))) return NOTHING;
  return c.communityAccess === 'announcements' ? RECEIPT : BOTH;
}
