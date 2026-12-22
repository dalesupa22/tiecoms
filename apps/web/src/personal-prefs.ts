import { useEffect, useSyncExternalStore } from 'react';
import type { ChatPersonalPreferenceDTO, PersonalPreferencesDTO } from '@tiecoms/contracts';
import { client, useClient } from './app-client.ts';
import { errorText } from './i18n.ts';
import { toast } from './menu.tsx';
import { setAccentPreference, setThemePreference } from './theme.ts';

const EMPTY: PersonalPreferencesDTO = { sections: [], conversations: {} };
let owner: string | null = null;
let value = EMPTY;
/** Ya respondió el servidor. Mientras tanto `value` es, a lo sumo, lo que se sabía de los archivados. */
let loaded = false;
let loading: Promise<void> | null = null;
let queue = Promise.resolve();
let focusSubscribed = false;
const listeners = new Set<() => void>();
const announce = () => listeners.forEach((listener) => listener());
const applyAppearance = () => { if (value.appearance) { setThemePreference(value.appearance.mode); setAccentPreference(value.appearance.accent); } else setAccentPreference(null); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

// ---------- Archivados de la última vez ----------
// Los chats salen al instante de la copia local; sin esto, los archivados se verían y contarían hasta que llegara la respuesta.
const ARCHIVED = 'chaggu:archived:';
function remember(userId: string) {
  const ids = Object.keys(value.conversations).filter((id) => value.conversations[id]?.archived);
  try { if (ids.length) localStorage.setItem(ARCHIVED + userId, JSON.stringify(ids)); else localStorage.removeItem(ARCHIVED + userId); } catch { /* sin almacenamiento */ }
}
/** Nada de otra cuenta queda en este navegador. */
function forget(except?: string) {
  try { for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith(ARCHIVED) && k !== ARCHIVED + except) localStorage.removeItem(k); } } catch { /* sin almacenamiento */ }
}
function remembered(userId: string): PersonalPreferencesDTO {
  forget(userId);
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(ARCHIVED + userId) ?? '[]');
    return Array.isArray(ids) && ids.length ? { sections: [], conversations: Object.fromEntries(ids.map((id) => [String(id), { archived: true }])) } : EMPTY;
  } catch { return EMPTY; }
}
/** De quién son las preferencias. Se puede llamar al pintar: no avisa a nadie. */
function own(userId: string | undefined) {
  if (!userId || owner === userId) return;
  owner = userId; value = remembered(userId); loaded = false; loading = null;
}
client.subscribe(() => {
  if (!owner || client.getState().status !== 'anonymous') return;
  owner = null; value = EMPTY; loaded = false; loading = null; forget();
});

export async function loadPersonalPreferences(userId: string, refresh = false) {
  if (owner !== userId) { own(userId); announce(); }
  if (loading) return loading;
  if (!refresh && loaded) return;
  const requestedOwner = userId;
  loading = client.request<PersonalPreferencesDTO>('/me/personal-preferences').then((data) => {
    if (owner === requestedOwner) { value = data; loaded = true; remember(userId); applyAppearance(); announce(); }
  }).finally(() => { if (owner === requestedOwner) loading = null; });
  return loading;
}

/** Las que ya llegaron, para leerlas fuera de React. */
export const personalPreferences = () => { own(client.getState().data?.me.id); return value; };

export function usePersonalPreferences() {
  const userId = useClient((state) => state.data?.me.id);
  useEffect(() => {
    if (!userId) return;
    if (owner !== userId || !loading) void loadPersonalPreferences(userId).catch((error) => toast(errorText(error)));
    if (!focusSubscribed) {
      focusSubscribed = true;
      window.addEventListener('focus', () => {
        const currentUser = client.getState().data?.me.id;
        if (currentUser) void queue.then(() => loadPersonalPreferences(currentUser, true)).catch((error) => toast(errorText(error)));
      });
    }
  }, [userId]);
  const snapshot = useSyncExternalStore(subscribe, () => { own(userId); return value; });
  return owner === userId ? snapshot : EMPTY;
}

/** Serializes writes from controls in multiple open chat panels. No optimistic state survives a failed save. */
export function updatePersonalPreferences(change: (current: PersonalPreferencesDTO) => PersonalPreferencesDTO) {
  const userId = client.getState().data?.me.id;
  const operation = queue.then(async () => {
    if (!userId || client.getState().data?.me.id !== userId) return;
    await loadPersonalPreferences(userId, true);
    if (client.getState().data?.me.id !== userId) return;
    const next = change(value);
    const saved = await client.request<PersonalPreferencesDTO>('/me/personal-preferences', { method: 'PUT', json: next });
    if (owner === userId) { value = saved; loaded = true; remember(userId); applyAppearance(); announce(); }
  });
  queue = operation.catch((error) => { toast(errorText(error)); });
  return operation;
}

export const updatePersonalChat = (id: string, patch: Partial<ChatPersonalPreferenceDTO>) => updatePersonalPreferences((current) => ({
  ...current, conversations: { ...current.conversations, [id]: { ...current.conversations[id], ...patch } },
}));

export const CHAT_FONTS = { system: 'inherit', serif: 'Georgia, "Times New Roman", serif', mono: 'ui-monospace, SFMono-Regular, Consolas, monospace', rounded: '"Avenir Next", "Trebuchet MS", sans-serif' } as const;
export const chatAppearanceStyle = (pref: ChatPersonalPreferenceDTO = {}) => ({ fontFamily: CHAT_FONTS[pref.font ?? 'system'] });

/** Atomic issue-view preferences: no read before write, unrelated preferences stay untouched. */
export function updateIssuePreferences(patch: NonNullable<PersonalPreferencesDTO['issues']>) {
  const userId = client.getState().data?.me.id;
  const operation = queue.then(async () => {
    if (!userId || client.getState().data?.me.id !== userId) return;
    const saved = await client.request<PersonalPreferencesDTO>('/me/personal-preferences', { method: 'PATCH', json: { issues: patch } });
    if (owner === userId) { value = saved; announce(); }
  });
  queue = operation.catch((error) => toast(errorText(error)));
  return operation;
}
