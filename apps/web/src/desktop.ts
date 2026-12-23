/**
 * Solo en la app de escritorio (Tauri, macOS y Windows). La envoltura en Rust se encarga de
 * abrir enlaces externos en el navegador, las descargas y el Llavero; aquí va lo que depende
 * del estado de la interfaz: navegar con los enlaces chaggu:// y el contador de no leídos.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { client } from './app-client.ts';
import { badgeWriter } from './badge.ts';
import { clearDesktopNotice } from './notices.ts';
import { navigate } from './router.ts';
import { isPending } from './inbox.ts';
import { inboxNow } from './use-inbox.ts';
import { currentTheme, subscribeTheme, themePreference } from './theme.ts';
import { backAfterUpdate } from './update-desktop.tsx';
import { setOsAlerts, type OsAlerts } from './webpush.ts';

async function consumeLink() {
  // Rust guarda el último destino y avisa. Consumirlo una sola vez aunque coincidan aviso y arranque.
  const path = await invoke<string | null>('take_pending_path');
  if (!path?.startsWith('/') || path.startsWith('//')) return false;
  clearDesktopNotice();
  navigate(path);
  return true;
}

/** Llamada entrante (CH038): la ventana vuelve aunque esté minimizada y pide atención hasta que la miren. */
export async function callAttention() {
  const win = getCurrentWindow();
  try { if (await win.isMinimized()) await win.unminimize(); } catch { /* sin permiso o sin ventana */ }
  await win.show().catch(() => {});
  await win.setFocus().catch(() => {});
  // 1 = Critical: en Windows la barra de tareas parpadea hasta que la tocan; en macOS el Dock rebota.
  await win.requestUserAttention(1).catch(() => {});
}

/** Mensaje nuevo con la ventana en segundo plano y sin notificaciones del sistema: el Dock rebota una vez / la barra de tareas parpadea. */
export function nudge() {
  void getCurrentWindow().requestUserAttention(2).catch(() => {});
}

/**
 * CH093: ¿el sistema deja a chaggu mostrar notificaciones? Si nunca se preguntó, lo pide (macOS muestra el diálogo).
 * Se vuelve a mirar al traer la ventana al frente, por si la persona lo cambió en Ajustes.
 */
async function checkOsAlerts(request: boolean) {
  try { setOsAlerts(await invoke<OsAlerts>('notification_status', { request })); } catch { setOsAlerts('unknown'); }
}
export function openNotificationSettings() {
  void invoke('open_notification_settings').catch(() => {});
}

export async function initDesktop() {
  void checkOsAlerts(true);
  window.addEventListener('focus', () => void checkOsAlerts(false));
  await listen('chaggu:navigate', () => { void consumeLink(); });
  const back = backAfterUpdate(), mac = navigator.userAgent.includes('Mac');
  // Windows vuelve a abrir la app con el enlace con que arrancó antes de actualizar: ese ya se atendió.
  if (back && !mac) await invoke('take_pending_path');
  if (!(await consumeLink()) && back) navigate(back, true);

  // Tema: la barra de título nativa y el fondo de la ventana acompañan a la web; Rust lo guarda para el próximo arranque.
  let sentTheme = '';
  const syncTheme = () => {
    const pref = themePreference(), dark = currentTheme() === 'dark', key = `${pref}:${dark}`;
    if (key === sentTheme) return;
    sentTheme = key;
    void invoke('set_theme', { pref, dark }).catch(() => {});
  };
  subscribeTheme(syncTheme);
  syncTheme();

  const win = getCurrentWindow();
  const syncDock = badgeWriter((n) => win.setBadgeCount(n > 0 ? n : undefined));
  let lastChats = -1, lastMessages = 0, lastRows: unknown;
  const update = () => {
    const { rows, unread } = inboxNow();
    if (rows === lastRows) return;
    lastRows = rows;
    // Windows no tiene globo en el ícono: la barra de tareas parpadea cuando llega algo nuevo con la ventana en segundo
    // plano. Aquí sí se miran los mensajes: uno más en un chat que ya estaba sin leer también debe avisar.
    const messages = rows.reduce((n, r) => n + (isPending(r) ? r.sum.unread : 0), 0);
    if (!mac && messages > lastMessages && !document.hasFocus()) void win.requestUserAttention(2).catch(() => {});
    lastMessages = messages;
    if (unread.all === lastChats) return;
    lastChats = unread.all;
    if (mac) void syncDock(unread.all);
  };
  client.subscribe(update);
  update();
  if (mac) window.addEventListener('focus', () => { void syncDock(lastChats); });

  // Sin el menú nativo del WebView («Atrás / Recargar»): donde la app no pone el suyo, no sale nada. Se deja en
  // campos de texto y con texto seleccionado (copiar, pegar, revisar ortografía).
  document.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented) return;
    const el = e.target as HTMLElement | null;
    if (el?.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') || (getSelection()?.toString() ?? '') !== '') return;
    e.preventDefault();
  });

  // Cerrar la ventana durante una llamada no la esconde: pasa al modo mini, siempre encima.
  await listen('chaggu:closed', () => {
    void import('./call.ts').then((m) => {
      const v = m.currentCall();
      if (v && v.phase !== 'ended') window.dispatchEvent(new CustomEvent('chaggu:call-mini'));
    });
  });
}

// ---------- Modo mini de la llamada (como la ventana flotante de Meet) ----------
/**
 * El WebView de Mac no tiene Document Picture-in-Picture: la ventana de chaggu se achica a la llamada y queda
 * siempre encima de las demás apps. Al salir vuelve a su tamaño y lugar. `html.call-mini` hace que se vea solo
 * la llamada (styles.css).
 */
let saved: { w: number; h: number; x: number; y: number; minW: number; minH: number } | null = null;
export async function setCallMini(on: boolean) {
  const { LogicalSize, LogicalPosition } = await import('@tauri-apps/api/dpi');
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  if (on && !saved) {
    const size = (await win.innerSize()).toLogical(scale);
    const pos = (await win.outerPosition()).toLogical(scale);
    saved = { w: size.width, h: size.height, x: pos.x, y: pos.y, minW: 380, minH: 560 };
    document.documentElement.classList.add('call-mini');
    await win.setMinSize(new LogicalSize(300, 220));
    await win.setSize(new LogicalSize(400, 340));
    // Abajo a la derecha de la pantalla, como Meet.
    const sw = screen.availWidth, sh = screen.availHeight;
    await win.setPosition(new LogicalPosition(Math.max(0, sw - 420), Math.max(0, sh - 380)));
    await win.setAlwaysOnTop(true);
    await win.show(); await win.unminimize();
  } else if (!on && saved) {
    const s = saved;
    saved = null;
    document.documentElement.classList.remove('call-mini');
    await win.setAlwaysOnTop(false);
    await win.setMinSize(new LogicalSize(s.minW, s.minH));
    await win.setSize(new LogicalSize(s.w, s.h));
    await win.setPosition(new LogicalPosition(s.x, s.y));
    await win.setFocus();
  }
}
export const isCallMini = () => !!saved;

// Solo en compilaciones de prueba (VITE_CHAGGU_PROBE=1): deja probar el modo mini desde afuera.
if (import.meta.env.VITE_CHAGGU_PROBE) (window as any).__chagguMini = setCallMini;
