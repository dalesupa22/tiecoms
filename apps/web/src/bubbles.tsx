import { useEffect, useState, useSyncExternalStore } from 'react';
import { platform, useClient } from './app-client.ts';
import { pendingOf } from './home-order.ts';
import { badgeWriter } from './badge.ts';
import { t } from './i18n.ts';
import { navigate } from './router.ts';
import { Avatar } from './ui.tsx';
import { ensureWebPush, onOsAlerts, osAlerts } from './webpush.ts';
import type { PersonDTO } from '@tiecoms/contracts';

// ---------- Burbuja de mensaje nuevo (con la pestaña a la vista y en otro chat) ----------
type Bubble = { id: number; conversationId: string; seq: number; person: PersonDTO | null; title: string; place: string | null; body: string; mentioned: boolean };
let bubbles: Bubble[] = [];
let nextBubble = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const drop = (id: number) => { bubbles = bubbles.filter((x) => x.id !== id); emit(); };

/** Una burbuja por chat: un mensaje nuevo del mismo chat reemplaza la anterior. Máximo 3 a la vez. */
export function showMessageBubble(b: Omit<Bubble, 'id'>) {
  const id = nextBubble++;
  bubbles = [...bubbles.filter((x) => x.conversationId !== b.conversationId).slice(-2), { ...b, id }];
  emit();
  // CH093: con la ventana oculta o sin foco la burbuja espera a que la mires; antes se borraba a los 6 s sin que nadie
  // la viera (y si el sistema bloquea las notificaciones del navegador, era el único rastro del mensaje).
  const ttl = b.mentioned ? 9000 : 6000;
  const looking = () => document.visibilityState === 'visible' && document.hasFocus();
  if (looking()) { setTimeout(() => drop(id), ttl); return; }
  const onBack = () => {
    if (!looking()) return;
    window.removeEventListener('focus', onBack);
    document.removeEventListener('visibilitychange', onBack);
    setTimeout(() => drop(id), ttl);
  };
  window.addEventListener('focus', onBack);
  document.addEventListener('visibilitychange', onBack);
}

export function BubbleHost() {
  const list = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => bubbles);
  if (!list.length) return null;
  return (
    <div className="msg-bubbles" role="status" aria-live="polite">
      {list.map((b) => (
        <div key={b.id} className={`msg-bubble${b.mentioned ? ' at-me' : ''}`} role="button" tabIndex={0}
          onClick={() => { drop(b.id); navigate(`/c/${b.conversationId}?m=${b.seq}`); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { drop(b.id); navigate(`/c/${b.conversationId}?m=${b.seq}`); } }}>
          <Avatar person={b.person} size={36} />
          <div className="msg-bubble-text">
            <div className="msg-bubble-head"><b>{b.title}</b>{b.place && <span>{b.place}</span>}</div>
            <div className="msg-bubble-body">{b.body}</div>
          </div>
          <button className="msg-bubble-x" aria-label={t('common.close')} onClick={(e) => { e.stopPropagation(); drop(b.id); }}>×</button>
        </div>
      ))}
    </div>
  );
}

// ---------- Número de conversaciones sin leer en la pestaña (y en el ícono de la app instalada) ----------
// Llamada entrante: el título de la pestaña titila «📞 Fulano te está llamando» hasta contestar o colgar.
let titleFlash: string | null = null;
let flashOn = false;
let flashTimer: ReturnType<typeof setInterval> | null = null;
const titleListeners = new Set<() => void>();
const emitTitle = () => titleListeners.forEach((l) => l());
export function flashTitle(text: string | null) {
  if (flashTimer) clearInterval(flashTimer);
  flashTimer = null;
  titleFlash = text; flashOn = !!text;
  if (text) flashTimer = setInterval(() => { flashOn = !flashOn; emitTitle(); }, 1000);
  emitTitle();
}
const titleNow = () => (titleFlash && flashOn ? titleFlash : null);

const syncAppBadge = badgeWriter((n) => {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  return n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.();
});

export function useTabBadge() {
  const n = useClient((s) => (s.data?.conversations ?? []).reduce((k, c) => k + (pendingOf(c) > 0 || (c.unreadMentions ?? 0) > 0 ? 1 : 0), 0));
  const flash = useSyncExternalStore((l) => { titleListeners.add(l); return () => titleListeners.delete(l); }, titleNow);
  useEffect(() => {
    document.title = flash ?? (n > 0 ? `(${n > 99 ? '99+' : n}) chaggu` : 'chaggu');
  }, [n, flash]);
  useEffect(() => {
    // El Dock de Tauri tiene su propio contador de mensajes en desktop.ts.
    if (platform === 'macos' || platform === 'windows') return;
    const sync = () => { void syncAppBadge(n); };
    sync();
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, [n]);
  useEffect(() => () => { document.title = 'chaggu'; }, []);
}

// ---------- Escritorio con las notificaciones bloqueadas en macOS/Windows (CH093) ----------
export function OsAlertsBlocked() {
  const [v, setV] = useState(osAlerts);
  useEffect(() => onOsAlerts(setV), []);
  if (v !== 'denied') return null;
  return (
    <div className="notify-ask" role="alert">
      <span className="grow">🔕 {t('notif.osBlocked')}</span>
      <span className="notify-ask-btns">
        <button className="btn small accent" onClick={() => { void import('./desktop.ts').then((m) => m.openNotificationSettings()); }}>{t('notif.osOpen')}</button>
      </span>
    </div>
  );
}

// ---------- Pedir permiso de avisos del sistema (una franja en la barra, se puede posponer) ----------
const ASK_KEY = 'chaggu:notifyAskLater';
export function NotifyAsk() {
  const supported = typeof Notification !== 'undefined';
  const [perm, setPerm] = useState(() => (supported ? Notification.permission : 'denied'));
  const [later, setLater] = useState(() => { try { return Number(localStorage.getItem(ASK_KEY) ?? 0) > Date.now(); } catch { return false; } });
  if (!supported || perm !== 'default' || later) return null;
  return (
    <div className="notify-ask" role="note">
      <span className="grow">🔔 {t('notif.ask')}</span>
      <span className="notify-ask-btns">
        <button className="btn small accent" onClick={() => { void Notification.requestPermission().then(setPerm).catch(() => {}); }}>{t('notif.askBtn')}</button>
        <button className="btn small" onClick={() => { setLater(true); try { localStorage.setItem(ASK_KEY, String(Date.now() + 7 * 86400_000)); } catch {} }}>{t('notif.later')}</button>
      </span>
    </div>
  );
}

// ---------- Web: barra fija para activar los avisos del navegador (CH096) ----------
// Sin el permiso de notificaciones el navegador no se suscribe a Web Push y los avisos solo se ven con la pestaña
// abierta. Esta barra queda fija abajo hasta que se activen: «Ahora no» la oculta solo hasta recargar. Si el navegador
// los bloqueó ('denied'), explica cómo desbloquearlos (la web ya no puede volver a pedir el permiso).
export function NotifyBar() {
  const supported = platform === 'web' && typeof Notification !== 'undefined';
  const [perm, setPerm] = useState<NotificationPermission>(() => (supported ? Notification.permission : 'granted'));
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    if (!supported) return;
    let st: PermissionStatus | null = null;
    const sync = () => setPerm(Notification.permission);
    void navigator.permissions?.query({ name: 'notifications' as PermissionName }).then((p) => { st = p; p.addEventListener('change', sync); }).catch(() => {});
    addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => { st?.removeEventListener('change', sync); removeEventListener('focus', sync); document.removeEventListener('visibilitychange', sync); };
  }, [supported]);
  if (!supported || perm === 'granted' || hidden) return null;
  const ask = () => { void Notification.requestPermission().then((p) => { setPerm(p); if (p === 'granted') void ensureWebPush(); }).catch(() => {}); };
  const blocked = perm === 'denied';
  return (
    <div className="notify-bar" role="alert">
      <span className="grow">{blocked ? '🔕' : '🔔'} {t(blocked ? 'notif.barBlocked' : 'notif.barAsk')}</span>
      <span className="notify-bar-btns">
        {blocked
          ? <button className="btn small primary" onClick={() => location.reload()}>{t('notif.barRecheck')}</button>
          : <button className="btn small primary" onClick={ask}>{t('notif.askBtn')}</button>}
        <button className="btn small ghost" onClick={() => setHidden(true)}>{t('notif.later')}</button>
      </span>
    </div>
  );
}
