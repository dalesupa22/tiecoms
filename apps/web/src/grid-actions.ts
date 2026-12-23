/**
 * Lo que se hace con lo que se arrastra a la cuadrícula. Dos acciones grandes (Danny, 30-sep-2026):
 *  1) Llevar un correo o un mensaje de WhatsApp a un chat → queda como tarjeta en ese chat.
 *  2) Llevar un correo o una conversación de WhatsApp (o un chat) a un cuadrito → panel fijado en la cuadrícula.
 * Las usan la cuadrícula (Split.tsx), la bandeja (Tray.tsx) y los botones Fijar.
 */
import { client } from './app-client.ts';
import { errorText, t } from './i18n.ts';
import { toast } from './menu.tsx';
import { taskLink } from './app-links.ts';
import { sendAll, waitsInChat } from './sent.ts';
import { navigate } from './router.ts';
import { SECTIONS, TASKS_KEY, TASKS_SLOT, type MailProviderKey, type Section, mailKey, sectionKey, splitMain, waKey } from './grid-keys.ts';
import { type DragKind, MAX_PANES, currentPanes, dragType, openBeside, pinAt, rememberMeta } from './split.ts';
import { asMyself } from './screens/AnonMode.tsx';

export interface MailDrag { provider: MailProviderKey; id: string; subject: string; from: string }
export interface WaDrag { accountId: string; jid: string; name: string; isGroup: boolean }
export interface WaMsgDrag { accountId: string; jid: string; messageId: string; chatName: string; text: string }
export interface TaskDrag { id: string; title: string }
export type DragPayload = { kind: 'chat'; id: string } | { kind: 'section'; section: Section } | ({ kind: 'task' } & TaskDrag) | ({ kind: 'mail' } & MailDrag) | ({ kind: 'wa' } & WaDrag) | ({ kind: 'wamsg' } & WaMsgDrag);

/** Pone lo que se arrastra en el dataTransfer, con el tipo que dice qué es (así la bandeja lo sabe mientras se arrastra). */
export function setDrag(e: { dataTransfer: DataTransfer | null }, kind: DragKind, payload: object, label: string) {
  const dt = e.dataTransfer; if (!dt) return;
  dt.setData(dragType(kind), kind === 'chat' ? (payload as { id: string }).id : JSON.stringify(payload));
  dt.setData('text/plain', label);
  dt.effectAllowed = 'copyMove';
}
export function readDrag(dt: DataTransfer, kind: DragKind): DragPayload | null {
  const raw = dt.getData(dragType(kind));
  if (!raw) return null;
  if (kind === 'chat') return { kind, id: raw };
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const string = (key: string) => typeof p[key] === 'string' && p[key].length > 0 && p[key].length <= 2048;
    if (kind === 'section' && !SECTIONS.includes(p.section)) return null;
    if (kind === 'mail' && (!['google', 'microsoft'].includes(p.provider) || !string('id'))) return null;
    if ((kind === 'wa' || kind === 'wamsg') && (!string('accountId') || !string('jid'))) return null;
    if (kind === 'wamsg' && !string('messageId')) return null;
    if (kind === 'task' && !string('id')) return null;
    return { ...p, kind } as DragPayload;
  } catch { return null; }
}

/** La clave y el nombre del panel que sería esto en la cuadrícula (los mensajes sueltos no son un panel). */
export function paneOf(p: DragPayload): { key: string; title: string; sub?: string } | null {
  if (p.kind === 'chat') return { key: p.id, title: '' };
  if (p.kind === 'mail') return { key: mailKey(p.provider, p.id), title: p.subject || t('mail.noSubject'), sub: p.from };
  if (p.kind === 'wa') return { key: waKey(p.accountId, p.jid), title: p.name, sub: 'WhatsApp' };
  if (p.kind === 'section') return { key: sectionKey(p.section), title: p.section === 'tasks' ? t('nav.issues') : p.section === 'inbox' ? t('nav.mail') : p.section === 'agenda' ? t('nav.agenda') : p.section === 'trazo' ? t('nav.trazo') : p.section === 'calls' ? t('nav.calls') : 'WhatsApp', sub: p.section === 'wachats' ? t('grid.allChats') : undefined };
  return null;
}

/** Acción 1: a un chat. Tarea, correo o mensaje de WhatsApp como tarjeta en ese chat. Va con mi nombre: si ahí escribo en anónimo, se avisa antes. */
export function shareToChat(p: DragPayload, conversationId: string, chatName: string) {
  if (p.kind !== 'mail' && p.kind !== 'task' && p.kind !== 'wamsg') return;
  asMyself(conversationId, 'do', () => void (async () => {
    try {
      if (p.kind === 'mail') await client.shareMail({ provider: p.provider, messageId: p.id, conversationIds: [conversationId] });
      else if (p.kind === 'task') {
        const [stuck] = await sendAll([{ key: p.id, send: () => client.send(conversationId, `☑ ${p.title}\n${taskLink(p.id)}`) }], new Map());
        if (stuck) return void waitsInChat(stuck);
      } else await client.shareWhatsApp({ accountId: p.accountId, jid: p.jid, messageId: p.messageId, conversationIds: [conversationId] });
      toast(t('grid.sharedTo', { name: chatName }), { label: t('lin.open'), run: () => navigate(`/c/${conversationId}`) });
    } catch (e) { toast(errorText(e)); }
  })());
}

/** Acción 2 desde la cuadrícula a la vista: abre al lado (o reemplaza el panel donde se soltó). */
export function openInGrid(p: DragPayload, active: string | null, replace: string | null): boolean {
  const pane = paneOf(p); if (!pane) return false;
  if (p.kind !== 'chat') rememberMeta(pane.key, { title: pane.title, sub: pane.sub });
  const r = openBeside(pane.key, active, replace);
  if (r === 'blocked') toast(t('grid.allPinned'));
  return r !== 'blocked';
}

/** Acción 2 desde la bandeja o el botón Fijar: queda fijado en el cuadrito elegido. Devuelve el lugar (0–3) o -1. */
export function pinToSlot(p: DragPayload, index: number, chatTitle?: string): number {
  const pane = paneOf(p); if (!pane) return -1;
  // La columna alta de la derecha es solo de Tareas.
  if (index === TASKS_SLOT && pane.key !== TASKS_KEY) { toast(t('grid.tasksOnly')); return -1; }
  const at = pinAt(pane.key, index, p.kind === 'chat' ? undefined : { title: pane.title, sub: pane.sub });
  if (at < 0) { toast(splitMain(currentPanes()).main.length >= MAX_PANES ? t('grid.slotPinned') : t('grid.allPinned')); return -1; }
  const name = p.kind === 'chat' ? chatTitle ?? '' : pane.title;
  toast(pane.key === TASKS_KEY ? t('grid.pinnedTasks', { name }) : t('grid.pinnedAt', { name, n: at + 1 }), { label: t('grid.see'), run: () => navigate('/cuadricula') });
  return at;
}
