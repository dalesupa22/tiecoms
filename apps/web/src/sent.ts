import { useEffect, useRef } from 'react';
import type { PendingMessage } from '@tiecoms/client-core';
import { client } from './app-client.ts';
import { t } from './i18n.ts';
import { toast } from './menu.tsx';
import { navigate } from './router.ts';

/**
 * Mandar algo a un chat desde otra parte: contestar en Menciones, reenviar, compartir (CH125). «Enviado» se dice cuando el
 * servidor lo recibió, no cuando quedó en la cola. Lo que no quiso recibir vuelve a la ventana de donde salió, con el motivo.
 */
/** Por qué no salió, con las palabras de su burbuja. */
export const whyNot = (p: PendingMessage) => `${t('chat.notSent')}${p.error ? ` · ${p.error}` : ''}`;
/** La ventana de donde salió ya se cerró: espera en su chat, donde se reintenta o se descarta. */
export const waitsInChat = (p: PendingMessage) => toast(whyNot(p), { label: t('lin.open'), run: () => navigate(`/c/${p.conversationId}`) }, 7000);
/** ¿Sigue abierta la ventana de donde salió? */
export function useHere() {
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  return here;
}

/** Un envío por hacer. `key`: qué lleva y a dónde, para no mandarlo dos veces al reintentar. */
export interface Part { key: string; send: () => Promise<string | undefined> }
/**
 * Los manda en orden y espera a que el servidor conteste por todos. Devuelve los que no quiso. `went` recuerda con qué id salió
 * cada uno: si algo falla a mitad de camino, al reintentar no se repite lo que ya salió o todavía va en la cola.
 */
export async function sendAll(parts: Part[], went: Map<string, string>): Promise<PendingMessage[]> {
  for (const { key, send } of parts) {
    const id = went.has(key) ? undefined : await send();
    if (id) went.set(key, id);
  }
  const ends = await Promise.all(parts.map(async ({ key }) => {
    const stuck = went.has(key) ? await client.sent(went.get(key)!) : null;
    if (stuck) went.delete(key);
    return stuck;
  }));
  return ends.filter((p): p is PendingMessage => !!p);
}
/** Vuelven a la ventana: se sacan de la cola, para que no queden además en su chat. */
export const takeBack = (list: PendingMessage[]) => list.forEach((p) => client.discard(p.clientMessageId));
