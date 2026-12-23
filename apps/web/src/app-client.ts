import { useSyncExternalStore } from 'react';
import type { Platform } from '@tiecoms/contracts';
import { anonModeOf } from './anon-mode.ts';
import { draftsOf } from './drafts.ts';
import { clearForeignMeetingAttempts } from './meeting-attempt.ts';
import { clearForeignMeetingProof } from './meeting-oauth.ts';
import { browserLang } from './i18n.ts';
import { IndexedDbStorage, MemoryStorage, TieComsClient, type ClientNotice, type ClientState, type SecretStore } from '@tiecoms/client-core';

function makeStorage() {
  try { return typeof indexedDB !== 'undefined' ? new IndexedDbStorage('tiecoms') : new MemoryStorage(); } catch { return new MemoryStorage(); }
}

/** El mismo build corre en navegador, Tauri (macOS/Windows) y Capacitor (Android/iOS). */
function detectPlatform(): Platform {
  const w = window as any;
  if (w.Capacitor?.isNativePlatform?.()) return w.Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';
  if (w.__TAURI_INTERNALS__) return navigator.userAgent.includes('Windows') ? 'windows' : 'macos';
  return 'web';
}

export const platform = detectPlatform();

/**
 * En apps nativas no hay cookie httpOnly de mismo origen: el refresh token se
 * guarda en el dispositivo. Escritorio (Tauri): Llavero de macOS / Administrador
 * de credenciales de Windows. Capacitor: provisional en localStorage de la WebView.
 */
const tauriInvoke = (cmd: string, args?: Record<string, unknown>) => (window as any).__TAURI_INTERNALS__.invoke(cmd, args);
const nativeSecrets: SecretStore = platform === 'macos' || platform === 'windows'
  ? {
      // Un error del Llavero se propaga: client-core lo trata como transitorio y conserva la sesión (no es «sin sesión»).
      async get() { return (await tauriInvoke('secret_get')) ?? null; },
      async set(t) { await tauriInvoke('secret_set', { value: t || null }).catch(() => {}); },
    }
  : {
      async get() { try { return localStorage.getItem('tiecoms:rt'); } catch { return null; } },
      async set(t) { try { if (t) localStorage.setItem('tiecoms:rt', t); else localStorage.removeItem('tiecoms:rt'); } catch {} },
    };

/** Apps de escritorio (Tauri) en macOS y Windows. */
export const isDesktop = platform === 'macos' || platform === 'windows';

const en = browserLang() === 'en';
const mobile = navigator.userAgent.includes('Mobile');
const DEVICE_NAMES: Record<Platform, string> = {
  web: en ? (mobile ? 'Mobile browser' : 'Browser') : (mobile ? 'Navegador móvil' : 'Navegador'),
  macos: en ? 'chaggu for Mac' : 'chaggu para Mac', windows: en ? 'chaggu for Windows' : 'chaggu para Windows',
  android: 'chaggu Android', ios: 'chaggu iPhone', agent: en ? 'Agent' : 'Agente',
};

// En web, API en el mismo origen. En apps, la variable de build apunta a https://app.chaggu.com.
const baseUrl = (import.meta.env.VITE_API_ORIGIN as string | undefined) ?? '';
/** Rutas del API usadas directamente por la interfaz (p. ej. fotos en <img>). */
export const apiUrl = (path: string) => `${baseUrl}${path}`;

/** La interfaz registra aquí cómo mostrar avisos (notificación del sistema y toast). */
export const notices: { handler: ((n: ClientNotice) => void) | null } = { handler: null };

export const client = new TieComsClient({
  onNotice: (n) => notices.handler?.(n),
  baseUrl,
  platform,
  deviceName: DEVICE_NAMES[platform],
  storage: makeStorage(),
  secrets: platform === 'web' ? undefined : nativeSecrets,
});

/**
 * Lo que una pantalla recuerda mientras la app está abierta (un borrador, una lista ya cargada) es de una sola cuenta. Al
 * cerrar la sesión, y otra vez antes de pintar la de quien entre después, se olvida (CH125).
 */
const forgetters: (() => void)[] = [];
export const onOtherAccount = (forget: () => void) => { forgetters.push(forget); };
let account: string | null = null;

// Keep a proof only while the same signed-in identity owns this tab. Initial loading on
// the provider return must preserve it until bootstrap identifies the account.
client.subscribe(() => {
  const state = client.getState(), me = state.data?.me.id ?? null;
  if (state.status === 'anonymous' || me) {
    if (me !== account) { account = me; draftsOf(me); anonModeOf(me); forgetters.forEach((f) => f()); }
    try { clearForeignMeetingProof(sessionStorage, state.data?.me.id ?? null); clearForeignMeetingAttempts(localStorage, state.data?.me.id ?? null); } catch {}
  }
});

export function useClient<T>(select: (s: ClientState) => T): T {
  return useSyncExternalStore(client.subscribe, () => select(client.getState()));
}
