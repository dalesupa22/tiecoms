/**
 * Llegar al chat con alguien (CH140). Escribirle a una persona es escribirle por chaggu, venga de donde venga lo que se le contesta: un
 * WhatsApp o un correo se ve encima de la caja, y contestar por ahí es escogerlo.
 */
import { client } from './app-client.ts';
import { openTab, type Tab, type TalkRef, type ThreadRef } from './canales-base.ts';
import { prefill } from './drafts.ts';
import { errorText, t } from './i18n.ts';
import { toast } from './menu.tsx';
import { navigate } from './router.ts';
import { faceById } from './ui.tsx';

/** Con su chat directo (se crea si no lo había). Con la cuenta cerrada no se abre uno nuevo: se vuelve al que había. */
export const withDirect = (userId: string, then: (id: string) => unknown) => {
  const d = client.getState().data, closed = !!d && faceById(d, userId)?.left?.by === 'company', had = closed ? d.conversations.find((c) => c.kind === 'direct' && c.memberIds.length === 2 && c.memberIds.includes(userId)) : null;
  if (closed) { if (had) then(had.id); else toast(t('left.noChat')); return; }
  void client.openDirect(userId).then((r) => then(r.id)).catch((e) => toast(errorText(e)));
};
/** Al chat con esa persona, en ese canal y listo para escribir. */
export const goTab = (personId: string, tab: Tab, at: ThreadRef | TalkRef | undefined, done: () => void) => withDirect(personId, (id) => { done(); openTab(id, tab, at); navigate(`/c/${id}`); });
/** El cursor en la caja de chaggu, si hay teclado. En el celular no: taparía media conversación. */
export const cursorIn = (conversationId: string) => { if (matchMedia('(hover: hover) and (pointer: fine)').matches) prefill(conversationId, ''); };
/** A escribir en ese chat por chaggu. `at`: lo que se contesta, si llegó por otro canal; queda encima de la caja y no se busca nada más. */
export function writeIn(conversationId: string, at?: ThreadRef | TalkRef) {
  openTab(conversationId, 'chaggu', at); navigate(`/c/${conversationId}`); cursorIn(conversationId);
}
export const goChaggu = (personId: string, at: ThreadRef | TalkRef | undefined, done: () => void) => withDirect(personId, (id) => { done(); writeIn(id, at); });
