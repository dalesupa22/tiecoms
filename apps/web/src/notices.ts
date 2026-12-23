import type { ClientNotice } from '@tiecoms/client-core';
import { client, onOtherAccount, platform } from './app-client.ts';
import { getLang, t } from './i18n.ts';
import { stripChatFormat } from '@tiecoms/contracts';
import { dropToast, toast } from './menu.tsx';
import { BASE, navigate } from './router.ts';
import { isOpenInPanes } from './split.ts';
import { authorOf, conversationTitle, personById } from './ui.tsx';
import { companiesIn, companiesShort } from './companies.ts';
import { placeWorkspace } from './places.ts';
import type { BootstrapDTO, ConversationDTO } from '@tiecoms/contracts';
import { activeUntil, mayAlert, shouldSound } from './silence.ts';
import { playMessageSound, soundEnabled } from './sound.ts';
import { dismissIncomingCall, showIncomingCall } from './screens/Call.tsx';
import { onCallTranscriptEvent } from './call.ts';
import { showMessageBubble } from './bubbles.tsx';
import { devices, osAlerts, webPush } from './webpush.ts';

/**
 * En la app de escritorio (Tauri) el clic en la notificación del sistema no llega a la página: solo trae la ventana
 * al frente. Si la ventana vuelve al frente poco después de un aviso, se abre el chat y el tema de ese último mensaje.
 */
const isDesktopApp = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
let lastDesktopNotice: { path: string; at: number } | null = null;
export function clearDesktopNotice() { lastDesktopNotice = null; }
function rememberDesktopNotice(conversationId: string, seq: number) {
  if (!isDesktopApp()) return;
  lastDesktopNotice = { path: `/c/${conversationId}?m=${seq}`, at: Date.now() };
}
if (typeof window !== 'undefined') window.addEventListener('focus', () => {
  const n = lastDesktopNotice;
  lastDesktopNotice = null;
  if (n && Date.now() - n.at < 90_000) navigate(n.path);
});

/** En el chat abierto, ¿la vista está arriba, lejos del final (más de una pantalla)? */
function farFromEnd(conversationId: string) {
  const el = document.querySelector<HTMLElement>(`.msgs[data-conv-id="${conversationId}"]`);
  if (!el) return false;
  return el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight;
}

/** «Empresa - Grupo» (p. ej. «Xertify - General», «Los Andes + Rosario - Comité») para chats de un espacio; igual que en los push del servidor (groupLabels). */
export function groupNoticeTitle(d: BootstrapDTO, c: ConversationDTO): string | null {
  const ws = c.workspaceId ? d.workspaces.find((w) => w.id === c.workspaceId) : null;
  if (!ws || c.kind === 'direct') return null;
  const inside = ws.community ? [] : companiesIn(d, c), home = placeWorkspace(d, ws), title = conversationTitle(d, c);
  // Lo que hice a mi nombre no es de una empresa: solo el nombre del grupo.
  if (!inside.length && home.section === 'org' && home.org?.personId) return title;
  return `${inside.length > 1 ? companiesShort(inside) : inside[0]?.name ?? home.name} - ${title}`;
}

/**
 * Mensajes nuevos: suenan (sound.ts) si la pestaña está oculta, es de otro chat o estoy arriba en el
 * chat abierto; notificación del sistema solo si la pestaña no está a la vista. Nada con «No molestar»,
 * y en un chat silenciado solo las menciones (salvo «hasta que lo reactive»), igual que el push.
 * Recordatorios y reuniones: toast siempre; notificación del sistema si hay permiso y no hay «No molestar».
 */
/** Notificaciones del sistema de llamadas entrantes, para cerrarlas si contesto en otro dispositivo. */
const callNotes = new Map<string, Notification>();
/** Último aviso del sistema por chat (CH105): se cierra al llegar otro del mismo chat. */
const chatNotes = new Map<string, Notification>();

// Tauri entrega el aviso al sistema sin implementar Notification.close(). El cierre es
// opcional y nunca debe impedir el siguiente aviso ni la actualización de los no leídos.
function closeNote(note?: Notification) {
  try { note?.close?.(); } catch { /* El sistema no permite retirar este aviso. */ }
}

function systemNote(title: string, options: NotificationOptions, open: () => void): Notification | null {
  try {
    const note = new Notification(title, { ...options, icon: `${BASE}/icon-192.png` });
    note.onclick = () => { window.focus(); open(); closeNote(note); };
    return note;
  } catch {
    // El permiso puede cambiar o el navegador exigir un service worker. Conservar la burbuja.
    return null;
  }
}

/**
 * CH093: en el escritorio, `Notification.permission` siempre dice 'granted' (lo simula Tauri) aunque macOS o Windows
 * tengan bloqueadas las notificaciones de chaggu; ahí se descartaban sin que nadie se enterara. Se usa el permiso real.
 */
function systemCanNotify(): boolean {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  return !isDesktopApp() || osAlerts() === 'granted';
}

/**
 * CH092, un solo aviso por mensaje cuando no estoy mirando esta ventana:
 *  - escritorio: avisa él, salvo que esté mirando una pestaña de chaggu (ahí ya lo veo);
 *  - web: si la app de escritorio está abierta y el sistema le deja notificar (CH093), avisa ella; si este navegador tiene Web Push, avisa el service worker
 *    (también con la pestaña dormida o cerrada). En esos casos esta pestaña no suena ni muestra nada.
 */
function anotherClientAlerts(): boolean {
  if (isDesktopApp()) return devices.webFocused;
  return platform === 'web' && (devices.desktop || webPush.active);
}

// El aviso de que esta pestaña se cerró sobra apenas alguien vuelve a entrar en ella.
onOtherAccount(() => { if (client.getState().data) dropToast('other-account'); });

export function handleNotice(n: ClientNotice) {
  if (n.kind === 'devices') { devices.desktop = n.desktop; devices.webFocused = n.webFocused; return; }
  if (n.kind === 'otherAccount') {
    // La pestaña se cierra enseguida: antes, las cajas guardan lo último que se alcanzó a escribir.
    window.dispatchEvent(new Event('pagehide'));
    toast(`${t('tab.other', { name: n.name })}${n.unsent ? ` ${t('tab.otherKept')}` : ''}`, { label: t('tab.otherGo'), run: () => location.assign(`${BASE}/`) }, 86_400_000, 'other-account');
    return;
  }
  if (n.kind === 'askDropped') { toast(t('ask.dropped'), undefined, 9000); return; }
  const d = client.getState().data;
  if (!d) return;
  const dnd = activeUntil(d.me.dndUntil);
  const canNotify = !dnd && systemCanNotify();
  if (n.kind === 'message') {
    const conv = d.conversations.find((c) => c.id === n.conversationId);
    // «No la estoy mirando»: pestaña oculta o ventana sin foco (otra app encima). En escritorio y con la pestaña
    // activa detrás de otras ventanas visibilityState sigue en 'visible', y antes solo salía la burbuja interna.
    const hidden = document.visibilityState !== 'visible' || !document.hasFocus();
    const current = location.pathname === `${BASE}/c/${n.conversationId}` || isOpenInPanes(n.conversationId);
    const check = {
      fromOther: n.message.authorId !== d.me.id && n.message.kind === 'text', mutedUntil: conv?.mutedUntil, mentioned: !!n.mentioned,
      dndUntil: d.me.dndUntil, soundOn: soundEnabled(), hidden, current, farFromEnd: current && !hidden && farFromEnd(n.conversationId),
    };
    if (!mayAlert(check)) return;
    // Avisa otro lado (service worker con Web Push o la app de escritorio): aquí ni suena ni notifica, pero la burbuja
    // queda en la pestaña (CH093): si el sistema bloquea esas notificaciones, es lo que se ve al volver.
    const deferred = hidden && anotherClientAlerts();
    if (!deferred && shouldSound(check)) playMessageSound(conv?.sound ?? d.me.messageSound, !!n.mentioned);
    const who = authorOf(d, n.message)?.name ?? '';
    // Una sola vista: nunca el contenido en la notificación.
    const body = n.message.viewOnce ? (n.message.attachments?.some((x) => x.kind === 'voice') ? t('once.voice') : n.message.attachments?.length ? t('once.photo') : t('once.message')) : stripChatFormat(n.message.body).slice(0, 160);
    const group = conv ? groupNoticeTitle(d, conv) : null;
    let notified = false;
    if (hidden && canNotify && !deferred) {
      const title = n.mentioned ? t('mention.mentionedYou', { name: who }) : null;
      // CH105: etiqueta propia por mensaje; con la del chat macOS reemplazaba el aviso anterior sin mostrar nada.
      const tag = `${n.conversationId}:${n.message.seq}`;
      // Directo: el título del chat es la misma persona; no repetir «Ana · Ana».
      const chat = group ?? (conv ? conversationTitle(d, conv) : 'chaggu');
      const heading = title ?? group ?? (conv?.kind === 'direct' ? who || 'chaggu' : `${who} · ${chat}`);
      const preview = title ? `${chat}: ${body}` : group ? `${who}: ${body}` : body;
      const note = systemNote(heading, { body: preview, tag }, () => navigate(`/c/${n.conversationId}?m=${n.message.seq}`));
      if (note) {
        notified = true;
        closeNote(chatNotes.get(n.conversationId));
        if (typeof note.close === 'function') chatNotes.set(n.conversationId, note);
        else chatNotes.delete(n.conversationId);
        rememberDesktopNotice(n.conversationId, n.message.seq);
      }
    }
    // CH093: con la ventana oculta la burbuja queda también aunque haya salido la notificación del sistema: macOS o
    // Windows pueden tener bloqueado el navegador (Notification.permission dice 'granted' igual) y la descartan sin aviso.
    if (!current || hidden) {
      // Escritorio en segundo plano sin notificaciones del sistema: que al menos rebote el Dock / parpadee la barra.
      if (hidden && isDesktopApp() && !notified && !deferred) void import('./desktop.ts').then((m) => m.nudge());
      // En otra pantalla (o con la pestaña oculta y sin permiso de avisos): burbuja con quién, dónde y el mensaje; un clic abre el chat.
      const person = authorOf(d, n.message);
      showMessageBubble({
        conversationId: n.conversationId, seq: n.message.seq, person, mentioned: !!n.mentioned, body,
        title: n.mentioned ? t('mention.mentionedYou', { name: who }) : who,
        place: group ?? (conv && conv.kind !== 'direct' ? conversationTitle(d, conv) : null),
      });
    }
    return;
  }
  if (n.kind === 'reaction') {
    // Reacción a un mensaje mío: toast si estoy en otra pantalla; notificación del sistema si la pestaña no está a la vista.
    const current = location.pathname === `${BASE}/c/${n.conversationId}` || isOpenInPanes(n.conversationId);
    if (document.visibilityState === 'visible' && current) return;
    // Igual que el push de reacciones: nada con «No molestar» ni en un chat silenciado.
    if (dnd || activeUntil(d.conversations.find((c) => c.id === n.conversationId)?.mutedUntil)) return;
    const who = personById(d, n.userId)?.name.split(' ')[0] ?? '';
    // Un mensaje sin texto (foto, archivo, GIF, nota de voz) se nombra por lo que trae, no «».
    const att = n.message.attachments?.[0];
    const excerpt = n.message.body.replace(/\s+/g, ' ').trim().slice(0, 60)
      || (att ? (att.kind === 'voice' ? `🎤 ${t('once.voice')}` : att.contentType?.startsWith('image/') ? `📷 ${att.name}` : `📎 ${att.name}`) : t('react.yourMessage'));
    const text = t('react.notice', { name: who, emoji: n.emoji, excerpt });
    const go = () => navigate(`/c/${n.conversationId}?m=${n.message.seq}`);
    if (document.visibilityState === 'visible' && document.hasFocus()) toast(text, { label: t('rem.open'), run: go }, 5000);
    else if (canNotify && !anotherClientAlerts()) {
      systemNote(text, { tag: `react-${n.message.id}` }, go);
    }
    return;
  }
  if (n.kind === 'mentionsDropped') {
    const names = n.userIds.map((id) => (id === 'all' ? t('mention.allLabel') : personById(d, id)?.name ?? '?')).join(', ');
    toast(t('mention.dropped', { names }));
    return;
  }
  if (n.kind === 'callTranscript') { onCallTranscriptEvent(n.event); return; }
  if (n.kind === 'callHandled') {
    // Contesté o rechacé en otro de mis dispositivos: aquí deja de sonar y se cierra el aviso.
    dismissIncomingCall(n.callId);
    closeNote(callNotes.get(n.callId));
    callNotes.delete(n.callId);
    return;
  }
  if (n.kind === 'callRinging') {
    // El aviso en pantalla siempre (el cliente ya filtra «No molestar»); notificación del sistema si la pestaña está oculta.
    // Suena el tono de llamada (distinto de los mensajes) hasta contestar, rechazar o que termine.
    showIncomingCall(n.call, n.callerName, n.conversationTitle);
    // También con la ventana visible pero detrás de otras (escritorio): que se entere aunque no esté mirando.
    if ((document.visibilityState !== 'visible' || !document.hasFocus()) && canNotify) {
      const note = systemNote(`${n.call.kind === 'video' ? '🎥' : '📞'} ${t('call.incomingFrom', { name: n.callerName })}`,
        { body: n.conversationTitle ?? '', tag: `call-${n.call.id}`, requireInteraction: true }, () => navigate(`/c/${n.call.conversationId}`));
      if (typeof note?.close === 'function') callNotes.set(n.call.id, note);
    }
    return;
  }
  if (n.kind === 'taskInbox') {
    // Llamada con Lorena (7-oct): que se note cuando llega una tarea, no solo cuando se cierra.
    const who = n.item.actorId ? personById(d, n.item.actorId)?.name ?? t('common.participant') : 'chaggu';
    const en = getLang() === 'en';
    const verb = n.item.reason === 'review' ? (en ? 'asks you to review' : 'te pide revisar')
      : n.item.reason === 'reviewed' ? (en ? 'reviewed' : 'revisó')
      : n.item.reason === 'ticket' ? (en ? 'new ticket' : 'nuevo ticket')
      : (en ? 'assigned you' : 'te asignó');
    const title = n.issue?.title ?? '';
    const go = () => navigate(`/asuntos?issue=${n.item.issueId}`);
    toast(`📋 ${who} ${verb}: ${title}`, { label: t('rem.open'), run: go }, 12_000);
    if (!dnd) playMessageSound(null);
    if (canNotify && document.visibilityState !== 'visible') {
      systemNote(`📋 ${who} ${verb}`, { body: title, tag: `task-${n.item.issueId}` }, go);
    }
    return;
  }
  if (n.kind === 'eventSoon') {
    const ev = n.event;
    const text = t('cal.soon', { n: n.minutes, title: ev.title });
    const go = () => navigate(`/c/${ev.conversationId}`);
    toast(`📅 ${text}`, { label: t('rem.open'), run: go }, 15_000);
    if (canNotify) {
      systemNote(`📅 ${text}`, { body: ev.location ?? '', tag: `soon-${ev.id}`, requireInteraction: true }, go);
    }
    return;
  }
  const r = n.reminder;
  const conv = d.conversations.find((c) => c.id === r.conversationId);
  const title = r.note || (conv ? conversationTitle(d, conv) : 'chaggu');
  const go = () => navigate(`/c/${r.conversationId}${r.messageSeq ? `?m=${r.messageSeq}` : ''}`);
  toast(`⏰ ${title}`, { label: t('rem.open'), run: go }, 12_000);
  if (canNotify) {
    systemNote(`⏰ ${t('rem.alert')}`, { body: title, tag: r.id, requireInteraction: true }, go);
  }
}
