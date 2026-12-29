import type { WaChatDTO } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import { toChaggu } from './canales-base.ts';
import { errorText, t, tn } from './i18n.ts';
import { isPending, nextUnread, type InboxRow } from './inbox.ts';
import { navigate } from './router.ts';
import { setInbox, waChatPath } from './screens/WaInbox.tsx';
import { SPLIT_MEDIA } from './split.ts';
import type { SwipeAction } from './swipe.ts';
import { inboxNow } from './use-inbox.ts';
import { openMenuAt, toast } from './menu.tsx';
import { waKey } from './home-order.ts';

const UNDO_MS = 6500;
/** Los de WhatsApp no tienen «marcar como no leído» en el servidor: se le avisa cuando ya no se puede deshacer. */
const waLater = new Map<string, ReturnType<typeof setTimeout>>();
const readWaOnServer = (w: WaChatDTO) => {
  waLater.delete(waKey(w));
  void client.request(`/whatsapp/chats/${w.accountId}/${encodeURIComponent(w.jid)}/messages?limit=1`).catch(() => {});
};

/** Marca filas enteras como leídas (el chat y sus hilos). La lista cambia al instante; devuelve cómo deshacerlo. */
function readRows(rows: readonly InboxRow[]) {
  const chats: { id: string; from: number }[] = [], wa: WaChatDTO[] = [];
  for (const r of rows) {
    if (r.wa) {
      if (!r.wa.unread) continue;
      const w = r.wa;
      wa.push(w);
      client.markWaInboxRead(w.accountId, w.jid);
      clearTimeout(waLater.get(waKey(w)));
      waLater.set(waKey(w), setTimeout(() => readWaOnServer(w), UNDO_MS));
      continue;
    }
    for (const c of [r.c, ...r.kids]) {
      if (!c.unread && !c.unreadMentions) continue;
      chats.push({ id: c.id, from: c.lastReadSeq });
      client.releaseUnreadHold(c.id);
      if (c.lastReadSeq < c.lastMessageSeq) client.markRead(c.id, c.lastMessageSeq);
      else void client.markConversationRead(c.id).catch((e) => toast(errorText(e)));
    }
  }
  return () => {
    for (const w of wa) { clearTimeout(waLater.get(waKey(w))); waLater.delete(waKey(w)); client.putWaInbox(w); }
    // Cada chat vuelve a su primer mensaje sin leer; al final se piden los datos para recuperar también las menciones.
    void Promise.allSettled(chats.map((c) => client.markUnread(c.id, c.from + 1))).then(() => client.loadBootstrap()).catch(() => {});
  };
}

export function markRowsRead(rows: readonly InboxRow[]) {
  if (!rows.length) return;
  const undo = readRows(rows);
  toast(rows.length === 1 ? t('toast.markedRead') : tn(rows.length, 'read.doneOne', 'read.done'), { label: t('common.undo'), run: undo }, UNDO_MS);
}

/** «Marcar todo como leído». Si hay menciones, primero pregunta si esas se dejan: son las que más cuesta perder. */
export function markAllRead(rows: readonly InboxRow[], at: HTMLElement) {
  const rest = rows.filter((r) => !(r.sum.unreadMentions ?? 0));
  if (rest.length === rows.length) { markRowsRead(rows); return; }
  const box = at.getBoundingClientRect();
  openMenuAt(box.left, box.bottom + 4, [
    ...(rest.length ? [{ label: t('read.allButMentions'), hint: String(rest.length), onSelect: () => markRowsRead(rest) }] : []),
    { label: t('read.all'), hint: String(rows.length), onSelect: () => markRowsRead(rows) },
  ]);
}

/** Los chats que están en pantalla: cada uno sabe ir a lo que le falta por leer, sin contar el tema que se ve si es `past`. Dice si había a dónde. */
const showing = new Map<string, (past: boolean) => boolean>();
export function onUnread(id: string, go: (past: boolean) => boolean) {
  showing.set(id, go);
  return () => { if (showing.get(id) === go) showing.delete(id); };
}

let opened: string | null = null;
/** ¿Este chat se abrió desde la lista (o con «Siguiente») porque tenía algo por leer? */
export const openedToRead = (id: string) => opened === id;
/**
 * Abre lo que la fila muestra: el chat, el hilo con lo pendiente o el de WhatsApp. Un chat abre en lo de chaggu, aunque se haya
 * dejado en Correo. Si ya estaba en pantalla, tocarlo lleva al tema donde está lo que falta por leer: antes no pasaba nada.
 */
export function openRow(r: InboxRow, replace = false) {
  opened = isPending(r) ? r.lead.id : null;
  if (!r.wa) {
    const go = isPending(r) ? showing.get(r.lead.id) : undefined;
    toChaggu(r.lead.id); navigate(`/c/${r.lead.id}`, replace); go?.(false);
    return;
  }
  if (!client.isWaChatVisible(r.wa.accountId, r.wa.jid)) return;
  client.markWaInboxRead(r.wa.accountId, r.wa.jid);
  navigate(waChatPath(r.wa), replace);
}

// ---------- Ponerse al día sin volver a la lista ----------
export const nextKeys = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌥⇧↓' : 'Alt+Shift+↓';
const passed = new Map<string, string | null>();
export const nextFor = (rows: readonly InboxRow[], current: string | null) => nextUnread(rows, current, passed);

export function goNextUnread(current: string | null) {
  // Primero lo que falte en los otros temas de este mismo chat; después, el chat siguiente.
  if (current && showing.get(current)?.(true)) return;
  const { rows } = inboxNow();
  const here = rows.find((r) => r.id === current || r.kids.some((k) => k.id === current));
  if (here) passed.set(here.id, here.sum.lastMessageAt);
  const next = nextFor(rows, current);
  if (!next) { if (!rows.some(isPending)) toast(t('read.caughtUp')); return; }
  passed.set(next.id, next.sum.lastMessageAt);
  // En el celular «atrás» vuelve a la lista, no a los chats por los que ibas pasando.
  openRow(next, !!current && !matchMedia(SPLIT_MEDIA).matches);
}

// ---------- Deslizar una fila (swipe.ts): a la derecha fijar, como en iPhone; a la izquierda, leído ----------
export function rowSwipe(id: string): { right: SwipeAction | null; left: SwipeAction | null } | null {
  const r = inboxNow().rows.find((x) => x.id === id);
  if (!r) return null;
  const pinned = !!(r.wa ? r.wa.inboxPinnedAt : r.c.pinnedAt);
  const set = (on: boolean): Promise<boolean> => (r.wa ? setInbox(r.wa, { inboxPinned: on }).then((x) => !!x)
    : client.setConversationPrefs(r.id, { pinned: on }).then(() => true, (e) => { toast(errorText(e)); return false; }));
  // Un gesto se hace sin querer: se puede devolver.
  const pin = () => void set(!pinned).then((ok) => { if (ok) toast(t(pinned ? 'toast.unpinned' : 'toast.pinned'), { label: t('common.undo'), run: () => void set(pinned) }); });
  return {
    right: { tone: 'pin', label: t(pinned ? 'swipe.unpin' : 'swipe.pin'), run: pin },
    left: isPending(r) ? { tone: 'read', label: t('swipe.read'), run: () => markRowsRead([r]) }
      // En WhatsApp no existe «marcar como no leído».
      : r.wa || r.c.lastMessageSeq <= r.c.historyFromSeq ? null
      : { tone: 'unread', label: t('swipe.unread'), run: () => void client.markUnread(r.id, r.c.lastMessageSeq).catch((e) => toast(errorText(e))) },
  };
}
