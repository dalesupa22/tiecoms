import { useMemo, useRef, useState } from 'react';
import type { BootstrapDTO, ConversationDTO } from '@tiecoms/contracts';
import { memberTags } from './member-tags.ts';

/**
 * Lo que mantiene quieto a un chat mientras alrededor cambian cosas (CH125 · velocidad).
 * Cada mensaje que llega a cualquier chat reemplaza `data`; sin esto, un chat de 500 mensajes se volvía a pintar
 * entero por un contador ajeno o por cada letra escrita.
 */

/** Un objeto fijo cuyas funciones llaman siempre a la versión más reciente: se puede pasar a filas con `memo`. */
export function useSteadyApi<T extends { [K in keyof T]: (...args: any[]) => any }>(now: T): T {
  const latest = useRef(now);
  latest.current = now;
  const [api] = useState(() => {
    const out = {} as T;
    for (const key of Object.keys(now) as (keyof T)[]) out[key] = ((...args: unknown[]) => latest.current[key](...args)) as T[keyof T];
    return out;
  });
  return api;
}

/** De un chat, lo que se escribe dentro de un mensaje: su nombre, quiénes están y si puedo abrirlo. Los contadores no. */
const sameCard = (a: ConversationDTO, b: ConversationDTO) => a === b
  || (a.id === b.id && a.name === b.name && a.kind === b.kind && a.memberIds === b.memberIds && a.workspaceId === b.workspaceId
    && a.avatarUrl === b.avatarUrl && a.parentId === b.parentId && a.deriveKind === b.deriveKind && a.canPost === b.canPost && memberTags(a) === memberTags(b));

/** ¿Los mensajes ya pintados siguen diciendo la verdad con estos datos? */
export function sameDirectory(a: BootstrapDTO, b: BootstrapDTO): boolean {
  if (a === b) return true;
  if (a.me !== b.me || a.people !== b.people || a.organizations !== b.organizations || a.workspaces !== b.workspaces || a.features !== b.features) return false;
  const x = a.conversations, y = b.conversations;
  return x === y || (x.length === y.length && x.every((c, i) => sameCard(c, y[i]!)));
}

/** El mismo `data` mientras solo cambien contadores: personas, empresas y nombres de chats siguen iguales. */
export function useDirectory(d: BootstrapDTO): BootstrapDTO {
  const kept = useRef(d);
  if (!sameDirectory(kept.current, d)) kept.current = d;
  return kept.current;
}

export interface Kids { threads: ConversationDTO[]; sides: ConversationDTO[] }
const sameList = (a: ConversationDTO[], b: ConversationDTO[]) => a.length === b.length && a.every((c, i) => c === b[i]);
const recent = (a: ConversationDTO, b: ConversationDTO) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '');

/** Hilos y sidechats que cuelgan de cada mensaje, en una sola pasada (antes se buscaban mensaje por mensaje). */
export function kidsByMessage(conversations: readonly ConversationDTO[], conversationId: string, before?: ReadonlyMap<string, Kids>): Map<string, Kids> {
  const out = new Map<string, Kids>();
  for (const c of conversations) {
    if (c.parentId !== conversationId || !c.parentMessageId) continue;
    let kids = out.get(c.parentMessageId);
    if (!kids) out.set(c.parentMessageId, kids = { threads: [], sides: [] });
    (c.deriveKind === 'side' ? kids.sides : kids.threads).push(c);
  }
  for (const [id, kids] of out) {
    kids.threads.sort((a, b) => Number(!!a.returnedAt) - Number(!!b.returnedAt) || recent(a, b));
    kids.sides.sort(recent);
    const old = before?.get(id);
    if (old && sameList(old.threads, kids.threads) && sameList(old.sides, kids.sides)) out.set(id, old);
  }
  return out;
}

export function useKidsByMessage(conversations: readonly ConversationDTO[], conversationId: string) {
  const last = useRef<Map<string, Kids> | undefined>(undefined);
  return useMemo(() => (last.current = kidsByMessage(conversations, conversationId, last.current)), [conversations, conversationId]);
}
